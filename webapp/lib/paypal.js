const { randomUUID } = require('node:crypto');
const { Client, Environment, OrdersController, PaymentsController } = require('@paypal/paypal-server-sdk');
const { formatCents } = require('./pricing');

const live = (process.env.PAYPAL_MODE || 'sandbox').includes('live');

// Not a secret: PayPal's button needs it in the page. The secret below must never be sent to a browser.
const clientID = ((live ? process.env.PAYPAL_LIVE_CLIENT_ID : process.env.PAYPAL_SANDBOX_CLIENT_ID) || '').trim();

const client = new Client({
    clientCredentialsAuthCredentials: {
        oAuthClientId: clientID,
        oAuthClientSecret: (live ? process.env.PAYPAL_LIVE_SECRET : process.env.PAYPAL_SANDBOX_SECRET) || '',
    },
    environment: live ? Environment.Production : Environment.Sandbox,
    timeout: 30000,
});
const orders = new OrdersController(client);
const payments = new PaymentsController(client);

const usd = (cents) => ({ currencyCode: 'USD', value: formatCents(cents) });

// Turns a cart summary from pricing.js into a PayPal order request.
function orderRequest(summary, { returnUrl, cancelUrl }) {
    return {
        intent: 'CAPTURE',
        purchaseUnits: [{
            amount: { ...usd(summary.totalCents), breakdown: { itemTotal: usd(summary.totalCents) } },
            items: summary.items.map((item) => ({
                name: item.name.slice(0, 127),
                sku: item.sku,
                unitAmount: usd(item.unitCents),
                quantity: String(item.quantity),
            })),
        }],
        paymentSource: {
            paypal: { experienceContext: { returnUrl, cancelUrl, userAction: 'PAY_NOW' } },
        },
    };
}

// Returns the PayPal order ID and the page to send the buyer to.
async function createOrder(summary, urls) {
    const { result } = await orders.createOrder({
        body: orderRequest(summary, urls),
        paypalRequestId: randomUUID(),
    });
    const link = (result.links || []).find(({ rel }) => rel === 'payer-action' || rel === 'approve');
    if (!link) throw new Error('PayPal did not return an approval link');
    return { id: result.id, approvalUrl: link.href };
}

// Takes the payment once the buyer has approved it.
async function captureOrder(id) {
    const { result } = await orders.captureOrder({ id, paypalRequestId: id, prefer: 'return=representation' });
    return result;
}

// Orders from before the move to PayPal's current SDK can only be read and refunded with its older API.
const isLegacy = (id) => id.startsWith('PAYID-');

async function legacyRequest(path, { method = 'GET', body, headers } = {}) {
    const { accessToken } = await client.clientCredentialsAuthManager.fetchToken();
    const response = await fetch(`https://${live ? 'api-m' : 'api-m.sandbox'}.paypal.com/v1/payments/${path}`, {
        method,
        headers: { Authorization: `Bearer ${accessToken}`, ...(body && { 'Content-Type': 'application/json' }), ...headers },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
    });
    const text = await response.text();
    if (!response.ok) throw Object.assign(new Error(`status ${response.status}`), { statusCode: response.status, body: text });
    return JSON.parse(text);
}

const toCents = (value) => Math.round(Math.abs(Number(value)) * 100); // the older API can show refunds as negative

const legacyRefund = (refund, fee) => ({
    id: refund.id,
    status: String(refund.state).toLowerCase(),
    cents: toCents(refund.amount.total),
    feeCents: toCents(fee?.value || 0),
    date: refund.create_time,
});
const currentRefund = (refund) => ({
    id: refund.id,
    status: String(refund.status).toLowerCase(),
    cents: toCents(refund.amount.value),
    feeCents: toCents(refund.sellerPayableBreakdown?.paypalFee?.value || 0),
    date: refund.createTime,
});

// What PayPal knows about an order's payment, or null if nothing was paid:
// { id, status, cents, fee, refunds: [{ id, status, cents, feeCents, date }] }
// A refund's status is completed, pending, failed or cancelled. feeCents is the part of the fee PayPal gave back.
async function getPayment(orderID) {
    if (isLegacy(orderID)) {
        const payment = await legacyRequest(`payment/${encodeURIComponent(orderID)}`);
        const related = payment.transactions?.[0]?.related_resources || [];
        const sale = related.find((entry) => entry.sale)?.sale;
        return sale ? {
            id: sale.id,
            status: String(sale.state).toLowerCase(),
            cents: toCents(sale.amount?.total),
            fee: sale.transaction_fee?.value ?? null,
            refunds: related.filter((entry) => entry.refund).map((entry) => legacyRefund(entry.refund)),
        } : null;
    }
    const { result } = await orders.getOrder({ id: orderID });
    const paid = result.purchaseUnits?.[0]?.payments;
    const capture = paid?.captures?.[0];
    return capture ? {
        id: capture.id,
        status: String(capture.status).toLowerCase(),
        cents: toCents(capture.amount?.value),
        fee: captureFee(capture),
        refunds: (paid.refunds || []).map(currentRefund),
    } : null;
}

// Sends money back to the buyer. Takes the result of getPayment, and returns a refund like the ones in it.
// Sending the same refund again, such as after a timeout, gets the first one back instead of paying twice.
async function refundPayment(orderID, payment, cents) {
    const requestID = `${payment.id}-${payment.refunds.length}-${cents}`;
    if (isLegacy(orderID)) {
        const refund = await legacyRequest(`sale/${encodeURIComponent(payment.id)}/refund`, {
            method: 'POST',
            body: { amount: { total: formatCents(cents), currency: 'USD' } },
            headers: { 'PayPal-Request-Id': requestID },
        });
        return legacyRefund(refund, refund.refund_from_transaction_fee);
    }
    const { result } = await payments.refundCapturedPayment({
        captureId: payment.id,
        paypalRequestId: requestID,
        prefer: 'return=representation',
        body: { amount: usd(cents) },
    });
    return currentRefund(result);
}

// The fee PayPal took, such as "2.59", or null if it doesn't say.
const getFee = async (orderID) => (await getPayment(orderID))?.fee ?? null;

const captureFee = (capture) => capture?.sellerReceivableBreakdown?.paypalFee?.value ?? null;

module.exports = { live, clientID, createOrder, captureOrder, getPayment, refundPayment, getFee, captureFee, orderRequest, client };
