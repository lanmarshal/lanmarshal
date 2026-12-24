// A connection to Discord that stays open. It shows the bot as online, and tells us when someone clicks one of its buttons.
// The same goes for commands and forms. The site and a development copy can both be connected as the same bot. Each of them hears about every click.
const HELLO = 10, HEARTBEAT = 1, HEARTBEAT_ANSWER = 11, IDENTIFY = 2, VOICE = 4, RECONNECT = 7, INVALID = 9, EVENT = 0;
const ADDRESS = 'wss://gateway.discord.gg/?v=10&encoding=json';
// Discord resets the token of a bot that connects more than 1000 times a day, so this slows down a lot when it keeps failing.
const FIRST_WAIT = 5000, LONGEST_WAIT = 5 * 60 * 1000, STABLE = 10 * 60 * 1000;
const HOPELESS = { 4004: 'AUTH_DISCORD_TOKEN is not right', 4010: 'wrong shard', 4011: 'it is on too many servers', 4012: 'the version is too old', 4013: 'wrong intents', 4014: 'intents that are not allowed' };

// Calls "onInteraction" with each interaction. Returns { stop, join }: "join" puts the bot in a voice channel of a server, or in none.
function connect(onInteraction, { address = ADDRESS, firstWait = FIRST_WAIT } = {}) {
    let socket, heart, again, wait = firstWait, stopped = false, told = false;

    function open() {
        const opened = Date.now();
        const ws = socket = new WebSocket(address);
        let last = null, answered = true, over = false;
        const send = (op, d) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op, d })); };

        // Starts over, once per connection. A dead connection may take long to close, so this doesn't wait for that.
        function finish(code) {
            if (over) return;
            over = true;
            clearTimeout(heart);
            try { ws.close(); } catch { /* it was never open */ }
            if (stopped) return;
            if (HOPELESS[code]) return console.error(`Discord bot is offline: ${HOPELESS[code]}`);
            if (Date.now() - opened > STABLE) wait = firstWait;
            else if (wait > firstWait && !told) { told = true; console.error('Discord bot: the connection keeps failing. Trying again until it works'); }
            again = setTimeout(open, wait);
            again.unref();
            wait = Math.min(wait * 2, LONGEST_WAIT);
        }
        function beat(interval) {
            heart = setTimeout(() => {
                if (!answered) return finish();
                answered = false;
                send(HEARTBEAT, last);
                beat(interval);
            }, interval);
            heart.unref();
        }

        ws.addEventListener('message', ({ data }) => {
            if (over) return;
            const { op, d, s, t } = JSON.parse(data);
            if (s) last = s;
            if (op === HELLO) {
                beat(d.heartbeat_interval);
                send(IDENTIFY, {
                    token: process.env.AUTH_DISCORD_TOKEN.trim(),
                    intents: 0, // clicks always arrive, and nothing else is needed
                    properties: { os: process.platform, browser: 'lan-marshal', device: 'lan-marshal' },
                    presence: { status: 'online', afk: false, since: null, activities: [{ name: 'the tournaments', type: 3 }] }, // "Watching the tournaments"
                });
            } else if (op === HEARTBEAT) send(HEARTBEAT, last);
            else if (op === HEARTBEAT_ANSWER) answered = true;
            else if (op === RECONNECT || op === INVALID) finish();
            else if (op === EVENT && t === 'READY') { told = false; console.log('Discord bot is online'); }
            else if (op === EVENT && t === 'INTERACTION_CREATE') onInteraction(d);
        });
        ws.addEventListener('close', ({ code }) => finish(code));
        ws.addEventListener('error', () => finish());
    }

    open();
    return {
        stop() { stopped = true; clearTimeout(again); clearTimeout(heart); socket.close(); },
        join(guild_id, channel_id) {
            if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ op: VOICE, d: { guild_id, channel_id, self_mute: false, self_deaf: false } }));
        },
    };
}

module.exports = { connect };
