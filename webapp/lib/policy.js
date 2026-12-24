// The policy (rules and waiver) of an event, and who agreed to it. Every change is saved as a new version,
// so it stays known what exactly someone agreed to.
const db = require('../routes/database');

// The latest version, or null when the event has no policy.
async function currentPolicy(gathering_id) {
    const policy = await db.Policy.findOne({ where: { gathering_id }, order: [['id', 'DESC']] });
    return policy?.text ? policy : null;
}

// When people agreed, as a Map of user ID to agreement. Agreeing to an earlier version still counts,
// unless a later one asked everyone to agree again.
async function agreements(gathering_id, user_id) {
    const versions = await db.Policy.findAll({ attributes: ['id', 'ask_again'], where: { gathering_id }, order: [['id', 'ASC']] });
    const valid = versions.slice(Math.max(0, versions.findLastIndex((version) => version.ask_again))).map((version) => version.id);
    const rows = await db.PolicyAgreement.findAll({ where: { policy_id: valid, ...user_id && { user_id } }, order: [['id', 'ASC']] });
    return new Map(rows.map((row) => [row.user_id, row]));
}

// Changes what is known about someone's waiver for an event.
async function saveWaiver(gathering_id, user_id, values) {
    const [waiver] = await db.Waiver.findOrCreate({ where: { gathering_id, user_id }, defaults: { under_18: false } });
    return waiver.update(values);
}

// Whether people at an event still have to do something, as a function of user ID: { noPolicy, minor }.
// "noPolicy" is true for who didn't agree and didn't hand in a signed waiver either. "minor" is null for adults,
// and 'waiting' or 'received' for the waiver of someone under 18. An event without a policy asks nothing.
async function policyStates(gathering_id, user_id) {
    if (!await currentPolicy(gathering_id)) return () => ({ noPolicy: false, minor: null });
    const agreed = await agreements(gathering_id, user_id);
    const waivers = new Map((await db.Waiver.findAll({ where: { gathering_id, ...user_id && { user_id } } })).map((waiver) => [waiver.user_id, waiver]));
    return (id) => {
        const waiver = waivers.get(id);
        const received = Boolean(waiver?.received_at);
        return { noPolicy: !agreed.has(id) && !received, minor: waiver?.under_18 ? (received ? 'received' : 'waiting') : null };
    };
}

// Writes down that an adult agreed out loud, and which staff member asked. Does nothing when they had agreed already.
async function agreeInPerson(gathering_id, user_id, staff_id) {
    const policy = await currentPolicy(gathering_id);
    if (!policy || !(await policyStates(gathering_id, user_id))(user_id).noPolicy) return;
    await db.sequelize.transaction(async (transaction) => {
        const [agreement, created] = await db.PolicyAgreement.findOrCreate({ where: { policy_id: policy.id, user_id }, transaction });
        if (created) await db.PolicyWitness.create({ agreement_id: agreement.id, staff_id }, { transaction });
    });
}

// Takes that back after a wrong click. Only for the staff member who wrote it down, and only for the current version.
async function undoInPerson(gathering_id, user_id, staff_id) {
    const policy = await currentPolicy(gathering_id);
    const agreement = policy && await db.PolicyAgreement.findOne({ where: { policy_id: policy.id, user_id } });
    if (!agreement || !await db.PolicyWitness.destroy({ where: { agreement_id: agreement.id, staff_id } })) return;
    await agreement.destroy();
}

// Whether this visitor still has to agree to the policy of the event they are looking at.
async function mustAgree({ siteUID, gatheringID }) {
    return Boolean(siteUID) && (await policyStates(gatheringID, siteUID))(siteUID).noPolicy;
}

// The text in parts: { heading } for a line that starts with "# ", and { text } for the rest.
function partsOf(text) {
    return text.split(/^(# .*)$/m).map((part) => part.trim()).filter(Boolean)
        .map((part) => (part.startsWith('# ') ? { heading: part.slice(2).trim() } : { text: part }));
}

// Something to start from. Admins have to fill in the parts in [BRACKETS] before it can be saved.
const draft = (group) => `# About this policy
This applies to everyone who attends the event. "We" and "us" mean ${group}, including our staff and volunteers.

# Conduct
Treat other people, their equipment and the venue with respect. Harassment, threats, theft, cheating and illegal activity are not allowed. Follow the rules of the venue and the instructions of our staff. We can ask anyone who doesn't to leave, without a refund.

# Your equipment
You are responsible for your own equipment and belongings, and for any damage you cause. We are not responsible for anything that is lost, stolen or damaged, or for lost data.

# Our network
Don't use the network to attack, disrupt or get into other people's systems, or to share anything illegal.

# People under 18
Anyone who is under 18 at the event needs our waiver, filled out and signed by a legal guardian. Bring it with you, because we can't check you in without it. The link to it is at the bottom of this page.

# Photos and video
[WHETHER YOU TAKE PICTURES OR STREAM, AND WHAT SOMEONE CAN DO WHO DOESN'T WANT TO BE IN THEM]

# Refunds
[WHEN SOMEONE CAN GET THEIR MONEY BACK, AND WHAT HAPPENS IF THE EVENT IS CANCELLED]

# Risk and release of liability
Attending is voluntary. I understand that there are risks, such as tripping over cables, electrical equipment, flashing lights, long hours without sleep, and illness. I accept these risks. As far as the law of [YOUR STATE] allows, I release ${group} and the venue from claims for injury, loss or damage that come from attending.

# Agreement
By buying or using a ticket, I confirm that I have read this policy and agree to it.`;

module.exports = { currentPolicy, agreements, policyStates, saveWaiver, agreeInPerson, undoInPerson, mustAgree, partsOf, draft };
