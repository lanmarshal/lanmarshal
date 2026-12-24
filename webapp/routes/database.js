const { Sequelize, Model, DataTypes } = require('sequelize');
const { BATCHES } = require('../lib/caffeine');

// Create Sequelize instance
const sequelize = new Sequelize({
    dialect: 'sqlite',
    storage: './database.sqlite',
    logging: false,
});

class User extends Model { }
User.init({
    name: DataTypes.STRING,
    steamID: DataTypes.STRING,
    steamAvatar: DataTypes.STRING,
    superAdmin: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'user' });

// Steam accounts that can't log in. They don't need to have been here before.
class SteamBan extends Model { }
SteamBan.init({
    steam_id: { type: DataTypes.STRING, unique: true },
    reason: DataTypes.STRING, // the banned person sees this too
    banned_by: DataTypes.INTEGER, // a user
}, { sequelize, modelName: 'steamBan' });

class Gathering extends Model { }
Gathering.init({
    name: DataTypes.STRING,
    visible: DataTypes.BOOLEAN,
    date_start: DataTypes.DATE,
    date_stop: DataTypes.DATE,
    address1: DataTypes.STRING,
    address2: DataTypes.STRING,
    city: DataTypes.STRING,
    state: DataTypes.STRING,
    zip: DataTypes.STRING,
    website: DataTypes.STRING,
}, { sequelize, modelName: 'gathering' });

class GatheringAdmin extends Model { }
GatheringAdmin.init({
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
    added_by_user: DataTypes.INTEGER,
}, { sequelize, modelName: 'gatheringAdmin' });

class GatheringStaff extends Model { }
GatheringStaff.init({
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
    added_by_user: DataTypes.INTEGER,
}, { sequelize, modelName: 'gatheringStaff' });

class GatheringTicket extends Model { }
GatheringTicket.init({
    user_id: DataTypes.INTEGER,
    gathering_id: DataTypes.INTEGER,
    item_id: DataTypes.INTEGER,
    ticket_uuid: DataTypes.UUID,
    seats: DataTypes.INTEGER,
    checked_in: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'gatheringTicket' });

class GatheringNews extends Model { }
GatheringNews.init({
    gathering_id: DataTypes.INTEGER,
    date_start: DataTypes.DATE,
    date_stop: DataTypes.DATE,
    created_by: DataTypes.INTEGER,
    title: DataTypes.STRING,
    article: DataTypes.TEXT,
    visible: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'gatheringNews' });

// The rules and waiver of an event. Each change adds a version, and the last one counts. See lib/policy.js.
class Policy extends Model { }
Policy.init({
    gathering_id: DataTypes.INTEGER,
    text: DataTypes.TEXT, // empty when there is no policy any more
    ask_again: DataTypes.BOOLEAN, // whether agreeing to an earlier version stopped counting
    created_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'policy' });

// Who agreed to which version, and when (createdAt).
class PolicyAgreement extends Model { }
PolicyAgreement.init({
    policy_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'policyAgreement', indexes: [{ unique: true, fields: ['policy_id', 'user_id'] }] });

// Agreements that someone gave out loud at check-in, and the staff member who asked. Only for super admins to see.
class PolicyWitness extends Model { }
PolicyWitness.init({
    agreement_id: { type: DataTypes.INTEGER, unique: true },
    staff_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'policyWitness' });

// Who said they are under 18 at an event, and whose signed paper waiver staff received. Only for staff to see.
class Waiver extends Model { }
Waiver.init({
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
    under_18: DataTypes.BOOLEAN,
    received_by: DataTypes.INTEGER, // the staff member who took it, or null
    received_at: DataTypes.DATE,
}, { sequelize, modelName: 'waiver', indexes: [{ unique: true, fields: ['gathering_id', 'user_id'] }] });

// The PDFs of the waiver that super admins uploaded. The one that was put into use last counts. See lib/waiver_files.js.
class WaiverFile extends Model { }
WaiverFile.init({
    file: DataTypes.STRING, // its name in the waivers folder, or null for the one that comes with the site
    name: DataTypes.STRING, // what it was called when it was uploaded
    created_by: DataTypes.INTEGER,
    used_at: DataTypes.DATE,
}, { sequelize, modelName: 'waiverFile' });

// Photos of signed waivers, taken at check-in. Only super admins can open them.
class WaiverPhoto extends Model { }
WaiverPhoto.init({
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER, // whose waiver it is
    file: DataTypes.STRING, // its name in the waivers/signed folder
    created_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'waiverPhoto', indexes: [{ fields: ['gathering_id', 'user_id'] }] });

// The games people own on Steam. See lib/steam_games.js.
class SteamGame extends Model { }
SteamGame.init({
    id: { type: DataTypes.INTEGER, primaryKey: true }, // Steam's own number for it
    name: DataTypes.STRING,
}, { sequelize, modelName: 'steamGame', timestamps: false });

// How a game can be played, from the Steam store: the numbers of its categories, such as "2,9,38".
class SteamGameInfo extends Model { }
SteamGameInfo.init({
    game_id: { type: DataTypes.INTEGER, primaryKey: true },
    categories: DataTypes.STRING, // empty when the store doesn't say
    adult: DataTypes.BOOLEAN, // null when it isn't in the store any more
    checked_at: DataTypes.DATE,
}, { sequelize, modelName: 'steamGameInfo', timestamps: false });

// When a game came out, from the Steam store.
class SteamGameRelease extends Model { }
SteamGameRelease.init({
    game_id: { type: DataTypes.INTEGER, primaryKey: true },
    released: DataTypes.DATE, // null when the store doesn't say
}, { sequelize, modelName: 'steamGameRelease', timestamps: false });

class OwnedGame extends Model { }
OwnedGame.init({
    user_id: DataTypes.INTEGER,
    game_id: DataTypes.INTEGER,
    recent: DataTypes.BOOLEAN, // played in the two weeks before we asked
}, { sequelize, modelName: 'ownedGame', timestamps: false, indexes: [{ unique: true, fields: ['user_id', 'game_id'] }] });

// When we last asked Steam for someone's games, and whether they are public.
class SteamLibrary extends Model { }
SteamLibrary.init({
    user_id: { type: DataTypes.INTEGER, unique: true },
    shared: DataTypes.BOOLEAN,
    checked_at: DataTypes.DATE,
}, { sequelize, modelName: 'steamLibrary', timestamps: false });

// What is on at an event, and when.
class ScheduleItem extends Model { }
ScheduleItem.init({
    gathering_id: DataTypes.INTEGER,
    title: DataTypes.STRING,
    description: DataTypes.TEXT,
    location: DataTypes.STRING,
    kind: DataTypes.STRING, // one of the KINDS in schedule.js
    date_start: DataTypes.DATE,
    date_stop: DataTypes.DATE, // null when there is no set end
    visible: DataTypes.BOOLEAN,
    approved: DataTypes.BOOLEAN, // false for a visitor's suggestion that staff haven't looked at
    created_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'scheduleItem' });

// The drinks people can choose in the caffeine log, at every event.
class CaffeineDrink extends Model { }
CaffeineDrink.init({
    name: DataTypes.STRING,
    kind: DataTypes.STRING, // one of the KINDS in lib/caffeine.js
    mg: DataTypes.FLOAT, // in one of the usual size
    oz: DataTypes.FLOAT, // the usual size
    visible: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'caffeineDrink' });

// Which lists of drinks from lib/caffeine.js this site already added.
class CaffeineBatch extends Model { }
CaffeineBatch.init({
    number: { type: DataTypes.INTEGER, unique: true },
}, { sequelize, modelName: 'caffeineBatch' });

// What people drank.
class CaffeineEntry extends Model { }
CaffeineEntry.init({
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
    drink_id: DataTypes.INTEGER,
    name: DataTypes.STRING,
    oz: DataTypes.FLOAT, // each
    quantity: DataTypes.INTEGER,
    mg: DataTypes.INTEGER, // all together
}, { sequelize, modelName: 'caffeineEntry' });

// A tournament at an event. Until it has started, people can sign up and staff can change the teams.
class Tournament extends Model { }
Tournament.init({
    gathering_id: DataTypes.INTEGER,
    name: DataTypes.STRING,
    game: DataTypes.STRING,
    description: DataTypes.TEXT,
    kind: DataTypes.STRING, // one of the KINDS in lib/bracket.js
    team_size: DataTypes.INTEGER,
    max_teams: DataTypes.INTEGER, // null for no limit
    date_start: DataTypes.DATE,
    signups_open: DataTypes.BOOLEAN,
    visible: DataTypes.BOOLEAN,
    started: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'tournament' });

// The tournaments that visitors suggested, and who runs them. Ones that staff added aren't in here, and are always official.
class CommunityTournament extends Model { }
CommunityTournament.init({
    tournament_id: { type: DataTypes.INTEGER, unique: true },
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER, // who suggested it, and runs it
    approved: DataTypes.BOOLEAN, // by staff. Until then the tournament isn't visible
    official: DataTypes.BOOLEAN, // signed off by an admin
    asked_by: DataTypes.INTEGER, // the staff member who asked an admin to make it official
}, { sequelize, modelName: 'communityTournament' });

class TournamentTeam extends Model { }
TournamentTeam.init({
    tournament_id: DataTypes.INTEGER,
    name: DataTypes.STRING,
    captain_id: DataTypes.INTEGER, // null when nobody is on the team
    disabled: DataTypes.BOOLEAN, // doesn't take part
    seed: DataTypes.INTEGER, // its place in the draw, from 0. Null before the start and for teams that don't take part
    join_password: DataTypes.STRING, // hashed. Null when anyone can join
}, { sequelize, modelName: 'tournamentTeam' });

// Who is on which team, including the captain.
class TournamentPlayer extends Model { }
TournamentPlayer.init({
    tournament_id: DataTypes.INTEGER,
    team_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'tournamentPlayer', indexes: [{ unique: true, fields: ['tournament_id', 'user_id'] }] });

// The teams that staff seeded before the start, best first. The rest are drawn at random. The draw itself is in TournamentTeam.
class TournamentSeeding extends Model { }
TournamentSeeding.init({
    tournament_id: DataTypes.INTEGER,
    team_id: { type: DataTypes.INTEGER, unique: true },
    place: DataTypes.INTEGER, // from 1. There can be gaps, from teams that are gone or disabled
}, { sequelize, modelName: 'tournamentSeeding' });

// Who is looking for a team. Captains can add them to theirs. The row goes once they are on a team.
class TournamentLooking extends Model { }
TournamentLooking.init({
    tournament_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'tournamentLooking', indexes: [{ unique: true, fields: ['tournament_id', 'user_id'] }] });

// The score of a match. lib/bracket.js works out who played in it.
class TournamentResult extends Model { }
TournamentResult.init({
    tournament_id: DataTypes.INTEGER,
    match: DataTypes.INTEGER,
    score1: DataTypes.INTEGER,
    score2: DataTypes.INTEGER,
    entered_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'tournamentResult', indexes: [{ unique: true, fields: ['tournament_id', 'match'] }] });

// Whether captains can report scores, once someone saved a choice. Otherwise only in tournaments that visitors suggested.
class TournamentReporting extends Model { }
TournamentReporting.init({
    tournament_id: { type: DataTypes.INTEGER, unique: true },
    allowed: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'tournamentReporting' });

// The scores captains reported. A match gets its score once both captains report the same one, or when staff enter it.
class TournamentReport extends Model { }
TournamentReport.init({
    tournament_id: DataTypes.INTEGER,
    match: DataTypes.INTEGER, // the round, in a boiloff
    team_id: DataTypes.INTEGER, // whose captain reported it
    team1: DataTypes.INTEGER, // who played, as a correction can put other teams in the match. Null in a boiloff
    team2: DataTypes.INTEGER,
    score1: DataTypes.INTEGER, // the team's own score in a boiloff
    score2: DataTypes.INTEGER,
    entered_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'tournamentReport', indexes: [{ unique: true, fields: ['tournament_id', 'match', 'team_id'] }] });

// Who played in each round of a boiloff, and their score.
class TournamentRound extends Model { }
TournamentRound.init({
    tournament_id: DataTypes.INTEGER,
    round: DataTypes.INTEGER, // from 1
    team_id: DataTypes.INTEGER,
    score: DataTypes.INTEGER, // null until it is entered
}, { sequelize, modelName: 'tournamentRound', indexes: [{ unique: true, fields: ['tournament_id', 'round', 'team_id'] }] });

// The settings of a high score tournament or a contest. See lib/scores.js.
class TournamentScoring extends Model { }
TournamentScoring.init({
    tournament_id: { type: DataTypes.INTEGER, unique: true },
    tries: DataTypes.INTEGER, // or entries, for each person. Null for no limit
    low_wins: DataTypes.BOOLEAN,
    unit: DataTypes.STRING, // one of the UNITS in lib/scores.js, or votes
    date_stop: DataTypes.DATE, // no new scores after this. Null for no limit. In a contest, voting opens then
    vote_stop: DataTypes.DATE, // when voting closes in a contest
    finished: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'tournamentScoring' });

// The scores in a high score tournament, or the entries in a contest. The best one of each player counts.
class TournamentTry extends Model { }
TournamentTry.init({
    tournament_id: DataTypes.INTEGER,
    team_id: DataTypes.INTEGER,
    value: DataTypes.INTEGER, // points, or milliseconds. 0 in a contest
    title: DataTypes.STRING, // of an entry in a contest
    status: DataTypes.STRING, // waiting, counted or rejected
    file: DataTypes.STRING, // the screenshot. Null for a score that staff entered
    reason: DataTypes.STRING, // why it was rejected
    entered_by: DataTypes.INTEGER,
    checked_by: DataTypes.INTEGER, // who approved, rejected or corrected it
    won: DataTypes.INTEGER, // set when it won a tie with rock paper scissors. The lowest number won first
    won_by: DataTypes.INTEGER, // who recorded that
}, { sequelize, modelName: 'tournamentTry', indexes: [{ fields: ['tournament_id'] }] });

// Who can vote in a contest, once someone saved a choice. Otherwise each ticket is one vote.
class TournamentVoters extends Model { }
TournamentVoters.init({
    tournament_id: { type: DataTypes.INTEGER, unique: true },
    voters: DataTypes.STRING, // one of the VOTERS in lib/scores.js
}, { sequelize, modelName: 'tournamentVoter' });

// The company that sponsors a tournament. It only shows while that company says yes to the event, see lib/sponsors.js.
class TournamentSponsor extends Model { }
TournamentSponsor.init({
    tournament_id: { type: DataTypes.INTEGER, unique: true },
    sponsor_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'tournamentSponsor' });

// The votes in a contest.
class TournamentVote extends Model { }
TournamentVote.init({
    tournament_id: DataTypes.INTEGER,
    ticket_id: DataTypes.INTEGER, // the ticket it was made with. Null when each person has one vote
    user_id: DataTypes.INTEGER, // who voted
    try_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'tournamentVote', indexes: [{ unique: true, fields: ['tournament_id', 'ticket_id'] }] });

// Links staff added to the "At the LAN" menu.
class FunLink extends Model { }
FunLink.init({
    gathering_id: DataTypes.INTEGER,
    name: DataTypes.STRING,
    url: DataTypes.TEXT, // a web address, or a page on this site starting with /
    date_start: DataTypes.DATE, // when it shows. Null for no limit
    date_stop: DataTypes.DATE,
    visible: DataTypes.BOOLEAN,
}, { sequelize, modelName: 'funLink' });

// The icon staff picked for a link, such as "fa-solid fa-ticket". Links without one get a standard icon.
class FunLinkIcon extends Model { }
FunLinkIcon.init({
    link_id: { type: DataTypes.INTEGER, unique: true },
    icon: DataTypes.STRING,
}, { sequelize, modelName: 'funLinkIcon' });

// Pictures people added of an event. The files are in the gallery folder, as <file>.jpg and <file>_small.jpg.
class GalleryPhoto extends Model {}
GalleryPhoto.init({
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
    file: DataTypes.STRING,
    approved: DataTypes.BOOLEAN,
    approved_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'galleryPhoto' });

// The computers on people's profiles. See lib/computers.js.
class Computer extends Model { }
Computer.init({
    user_id: DataTypes.INTEGER,
    specs: DataTypes.TEXT, // JSON
    photos: DataTypes.TEXT, // JSON: [{ file, hidden }]
    shared: DataTypes.BOOLEAN, // others can see it
    retired: DataTypes.BOOLEAN,
    hidden: DataTypes.BOOLEAN, // by staff
}, { sequelize, modelName: 'computer' });

// Which computers people brought to an event. Once it is over, this has a copy of the computer as it was then.
class ComputerBrought extends Model { }
ComputerBrought.init({
    gathering_id: DataTypes.INTEGER,
    user_id: DataTypes.INTEGER,
    computer_id: DataTypes.INTEGER, // that one may be deleted by now
    specs: DataTypes.TEXT, // null until the event is over
    photos: DataTypes.TEXT,
}, { sequelize, modelName: 'computerBrought' });

// Whose Discord account is whose.
class DiscordLink extends Model { }
DiscordLink.init({
    user_id: { type: DataTypes.INTEGER, unique: true },
    discord_id: { type: DataTypes.STRING, unique: true },
    name: DataTypes.STRING, // in Discord, when they linked it
    may_move: DataTypes.BOOLEAN, // whether the bot may move them to another voice channel
}, { sequelize, modelName: 'discordLink' });

// The channels the bot made in Discord for tournaments, and the messages there with the rules and the list of teams.
class DiscordRoom extends Model { }
DiscordRoom.init({
    tournament_id: DataTypes.INTEGER,
    kind: DataTypes.STRING, // 'section', 'text', 'voice', 'rules', 'signup', 'notice', 'winner', 'lock' or 'role'
    channel_id: DataTypes.STRING, // for the messages 'rules' to 'winner' and a 'role', their ID. A 'lock' is there while nobody can write in the text channel
    section_id: DataTypes.STRING, // the channel ID of the section it is in
    match: DataTypes.INTEGER, // for voice channels and notices. 0 in a boiloff, and null for the apology after a false start
    team_id: DataTypes.INTEGER, // null when it is for everyone in the match
    told: DataTypes.BOOLEAN, // whether the players know: that the match is ready, or for the text channel, that it has started
    close_at: DataTypes.DATE, // when to delete it. For the text channel, everything goes
}, { sequelize, modelName: 'discordRoom' });

// Who has the role of a tournament in Discord, which staff can mention to reach all players.
class DiscordRoleMember extends Model { }
DiscordRoleMember.init({
    role_id: DataTypes.STRING,
    discord_id: DataTypes.STRING,
}, { sequelize, modelName: 'discordRoleMember' });

// Who the bot moved to one of its voice channels, and where they were before, to put them back when it closes.
class DiscordMove extends Model { }
DiscordMove.init({
    discord_id: { type: DataTypes.STRING, unique: true },
    channel_id: DataTypes.STRING, // where the bot put them
    from_id: DataTypes.STRING, // where they were
}, { sequelize, modelName: 'discordMove' });

// Where staff last chose to put a tournament's section in a Discord server: 'top', 'bottom', or the ID of the section above it.
class DiscordPlace extends Model { }
DiscordPlace.init({
    server_id: { type: DataTypes.STRING, unique: true },
    place: DataTypes.STRING,
}, { sequelize, modelName: 'discordPlace' });

// The gallery pictures that came from Discord. Kept when a picture is deleted, so it isn't added again.
class DiscordPhoto extends Model {}
DiscordPhoto.init({
    photo_id: DataTypes.INTEGER,
    attachment_id: { type: DataTypes.STRING, unique: true },
    author: DataTypes.STRING,
}, { sequelize, modelName: 'discordPhoto' });

// How far a Discord channel has been read.
class DiscordChannel extends Model {}
DiscordChannel.init({
    channel_id: { type: DataTypes.STRING, unique: true },
    last_message_id: DataTypes.STRING,
    since: DataTypes.STRING, // the DISCORD_GALLERY_SINCE setting it started with
}, { sequelize, modelName: 'discordChannel' });

// People who may use the Announcements page without being an admin. It isn't tied to an event.
class DiscordAnnouncer extends Model {}
DiscordAnnouncer.init({
    user_id: { type: DataTypes.INTEGER, unique: true },
    added_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'discordAnnouncer' });

// The cards that were sent from that page, so they can be changed or deleted.
class DiscordAnnouncement extends Model {}
DiscordAnnouncement.init({
    server_id: DataTypes.STRING,
    channel_id: DataTypes.STRING,
    channel_name: DataTypes.STRING,
    message_id: DataTypes.STRING,
    user_id: DataTypes.INTEGER, // who sent it
    topic: DataTypes.STRING, // the suggestion it was made from
    ping: DataTypes.STRING, // who was notified: '', 'here', 'everyone' or a role's ID
    card: DataTypes.TEXT, // JSON, see readCard in lib/announcements.js
    file: DataTypes.STRING, // an uploaded picture
}, { sequelize, modelName: 'discordAnnouncement' });

// Cards from that page that are sent later. Once sent, they move to the ones above.
class DiscordScheduled extends Model {}
DiscordScheduled.init({
    server_id: DataTypes.STRING,
    channel_id: DataTypes.STRING,
    channel_name: DataTypes.STRING,
    user_id: DataTypes.INTEGER,
    topic: DataTypes.STRING,
    ping: DataTypes.STRING,
    card: DataTypes.TEXT,
    file: DataTypes.STRING,
    send_at: DataTypes.DATE,
    started: DataTypes.BOOLEAN, // it is being sent at this moment
    problem: DataTypes.STRING, // why it wasn't sent. Someone has to choose a new time
}, { sequelize, modelName: 'discordScheduled' });

// When someone downloaded what the site knows about them.
class DataDownload extends Model {}
DataDownload.init({
    user_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'dataDownload' });

// People who asked to delete what the site knows about them. See lib/delete_data.js.
class DeletionRequest extends Model {}
DeletionRequest.init({
    user_id: DataTypes.INTEGER,
    state: DataTypes.STRING, // waiting, cancelled, refused or done
    reason: DataTypes.STRING, // why it was refused. They can see it
    decided_by: DataTypes.INTEGER, // the super admin. Null when they cancelled it themselves
    decided_at: DataTypes.DATE,
}, { sequelize, modelName: 'deletionRequest' });

// Who was deleted, and when (createdAt).
class DeletedUser extends Model {}
DeletedUser.init({
    user_id: { type: DataTypes.INTEGER, unique: true },
    name: DataTypes.STRING, // to know whose waivers and agreements were kept. Null when there are none
}, { sequelize, modelName: 'deletedUser' });

// What super admins chose on the Settings page. See lib/settings.js.
class SiteSetting extends Model {}
SiteSetting.init({
    name: { type: DataTypes.STRING, primaryKey: true },
    value: DataTypes.TEXT, // JSON
}, { sequelize, modelName: 'siteSetting' });

// The group's own logo and icon. See lib/identity.js.
class SitePicture extends Model {}
SitePicture.init({
    kind: { type: DataTypes.STRING, primaryKey: true },
    type: DataTypes.STRING, // such as image/png
    data: DataTypes.BLOB,
}, { sequelize, modelName: 'sitePicture' });

// Where ticket sales are posted in Discord. See lib/sales_webhooks.js.
class SalesWebhook extends Model {}
SalesWebhook.init({
    test: DataTypes.BOOLEAN, // for test purchases, and never for real ones
    name: DataTypes.STRING,
    url: DataTypes.STRING, // a secret
}, { sequelize, modelName: 'salesWebhook' });

// What will be removed from an old event soon. See lib/cleanup.js.
class CleanupNotice extends Model {}
CleanupNotice.init({
    gathering_id: DataTypes.INTEGER,
    kind: DataTypes.STRING, // one of the KINDS in there
    since: DataTypes.DATE, // when the site first said so
    seen: DataTypes.BOOLEAN, // by a super admin
}, { sequelize, modelName: 'cleanupNotice', indexes: [{ unique: true, fields: ['gathering_id', 'kind'] }] });

// Events that nothing is removed from for now.
class CleanupHold extends Model {}
CleanupHold.init({
    gathering_id: { type: DataTypes.INTEGER, unique: true },
}, { sequelize, modelName: 'cleanupHold' });

class SeatingRoomTemplate extends Model {}
SeatingRoomTemplate.init({
    name: DataTypes.STRING,
    description: DataTypes.STRING,
    notes: DataTypes.TEXT,
    room_width: DataTypes.INTEGER,
    room_height: DataTypes.INTEGER,
}, { sequelize, modelName: 'seatingRoomTemplate' });

class SeatingRoom extends Model {}
SeatingRoom.init({
    gathering_id: DataTypes.INTEGER,
    name: DataTypes.STRING,
    description: DataTypes.STRING,
    notes: DataTypes.TEXT,
    ticket_item_id: DataTypes.INTEGER,
    room_width: DataTypes.INTEGER,
    room_height: DataTypes.INTEGER,
}, { sequelize, modelName: 'seatingRoom' });

class SeatingRoomTemplateSeat extends Model {}
SeatingRoomTemplateSeat.init({
    room_id: DataTypes.INTEGER,
    x: DataTypes.INTEGER,
    y: DataTypes.INTEGER,
    icon: DataTypes.STRING,
    direction: DataTypes.INTEGER,
    sittable: DataTypes.BOOLEAN,
    staff: DataTypes.BOOLEAN,
},
 { sequelize, modelName: 'seatingRoomTemplateSeat' });

class SeatingSeats extends Model {}
SeatingSeats.init({
    gathering_id: DataTypes.INTEGER,
    room_id: DataTypes.INTEGER,
    x: DataTypes.INTEGER,
    y: DataTypes.INTEGER,
    icon: DataTypes.STRING,
    direction: DataTypes.INTEGER,
    sittable: DataTypes.BOOLEAN,
    staff: DataTypes.BOOLEAN,
    reserved: DataTypes.BOOLEAN,
    reserved_password: DataTypes.STRING,
    reserved_password_exipres: DataTypes.DATE,
}, { sequelize, modelName: 'seatingSeats' });

class SeatingSeatUsers extends Model {}
SeatingSeatUsers.init({
    gathering_id: DataTypes.INTEGER,
    room_id: DataTypes.INTEGER,
    x: DataTypes.INTEGER,
    y: DataTypes.INTEGER,
    ticket_id: DataTypes.INTEGER,
    user_id: DataTypes.STRING,
    user_steamid: DataTypes.STRING,
    user_handle: DataTypes.STRING,
    user_avatar: DataTypes.STRING,
}, { sequelize, modelName: 'seatingSeatUsers' });

async function isAdminbySteam(steamID) {
    if (typeof steamID == 'undefined') {
        // console.log("isAdminbySteam: steamID undefined");
        return false;
    }
    const userDB = User.findOne({ where: { steamID: steamID } }).then(userDB => {
        if (userDB && userDB.length != 0) {
            // console.log(userDB.superAdmin);
            return userDB.superAdmin;
        }
    })
}

// The event visitors see: the newest visible one, or null.
function findLiveGathering() {
    return Gathering.findOne({ where: { visible: true }, order: [['createdAt', 'DESC'], ['id', 'DESC']] });
}

// Super admins can switch to any event, including hidden ones, to set it up. Everyone else gets the live one.
// Returns null when there is no event for this visitor.
async function getCurrentGatheringID(req) {
    const { isSuperAdmin, viewGatheringID } = req.session;
    // Read it every time, so changes to the event show up for people who are already on the site.
    let gathering = isSuperAdmin && viewGatheringID ? await Gathering.findByPk(viewGatheringID) : null;
    if (!gathering) gathering = await findLiveGathering();
    if (!gathering && isSuperAdmin) gathering = await Gathering.findOne({ order: [['createdAt', 'DESC'], ['id', 'DESC']] });
    if (!gathering && !await Gathering.count()) {
        // New database: pages can't work without a gathering, so make one to edit.
        gathering = await Gathering.create({ name: "First Gathering", visible: true, date_start: new Date(), date_stop: new Date() });
    }
    if (!gathering) {
        req.session.gatheringID = null;
        req.session.gatheringName = null;
        return null;
    }
    req.session.gatheringName = gathering.name;
    req.session.gatheringID = gathering.id;
    req.session.gatheringAddress1 = gathering.address1;
    req.session.gatheringAddress2 = gathering.address2;
    req.session.gatheringCity = gathering.city;
    req.session.gatheringState = gathering.state;
    req.session.gatheringZip = gathering.zip;
    req.session.gatheringStart = gathering.date_start;
    req.session.gatheringStop = gathering.date_stop;
    return gathering.id;
}

// What someone may do. Being an admin or staff depends on the gathering.
async function findRoles(session) {
    const user = session.siteUID ? await User.findByPk(session.siteUID) : null;
    const has = async (model, gathering_id) => Boolean(user && await model.findOne({ where: { user_id: user.id, gathering_id } }));
    return {
        superAdmin: Boolean(user?.superAdmin),
        isAdmin: (gatheringID) => has(GatheringAdmin, gatheringID),
        isStaff: (gatheringID) => has(GatheringStaff, gatheringID),
    };
}

// Runs on every page load, so that adding or removing a role takes effect immediately.
async function refreshSession(req) {
    const { session } = req;
    const roles = await module.exports.findRoles(session);
    session.isSuperAdmin = roles.superAdmin;
    const gatheringID = await getCurrentGatheringID(req);
    session.isAdmin = session.isSuperAdmin || await roles.isAdmin(gatheringID);
    session.isStaff = session.isAdmin || await roles.isStaff(gatheringID);
    session.canAnnounce = session.isAdmin || Boolean(session.siteUID && await DiscordAnnouncer.count({ where: { user_id: session.siteUID } }));
    if (!session.isSuperAdmin) {
        session.seatManagerOn = false;
        session.viewGatheringID = null;
    }
    return gatheringID;
}


async function getRoomTemplates(req, res) {
    // TODO: Clean up Security here.
    if(req.session.gatheringID){ // && req.session.isSuperAdmin){
        //if for some reason the gatheringID isn't set we aren't showing shite.
        const roomTemplates = await SeatingRoomTemplate.findAll({ order: [ [ 'name', 'ASC' ]], });
        return roomTemplates;
    } else {
        return null;
    }
}

async function getRoomTemplateSeatsAll(req, res) {
    // TODO: Clean up Security here.
    if(req.session.gatheringID){ // && req.session.isSuperAdmin){
        //if for some reason the gatheringID isn't set we aren't showing shite.
        const roomTemplates = await SeatingRoomTemplateSeat.findAll({ order: [ [ 'id', 'ASC' ]], });
        return roomTemplates;
    } else {
        return null;
    }
}

async function getRoomTemplateSeatsRoom(req, res, template_room_id) {
    // TODO: Clean up Security here.
    if(req.session.gatheringID){ // && req.session.isSuperAdmin){
        //if for some reason the gatheringID isn't set we aren't showing shite.
        const roomTemplates = await SeatingRoomTemplateSeat.findAll({ where: { room_id: template_room_id }, order: [ [ 'id', 'ASC' ]], });
        return roomTemplates;
    } else {
        return null;
    }
}

async function getActiveRooms(req, res) {
    const activeRooms = await SeatingRoom.findAll({ where: { gathering_id: await getCurrentGatheringID(req) }, order: [ [ 'id', 'ASC' ]], });
    return activeRooms;
}

async function getActiveRoomSeats(req, res) {
    const activeRoomSeats = await SeatingSeats.findAll({ where: { gathering_id: await getCurrentGatheringID(req) }, order: [ [ 'id', 'ASC' ]], });
    return activeRoomSeats;

}

async function getActiveRoomSeatUsers(req, res) {
    const activeRoomSeatUsers = await SeatingSeatUsers.findAll({ where: { gathering_id: await getCurrentGatheringID(req) }, order: [ [ 'id', 'ASC' ]], });
    return activeRoomSeatUsers;
}

async function getTicketsForUser(req, res) {
    const userTickets = await GatheringTicket.findAll({ where: { gathering_id: await getCurrentGatheringID(req), user_id: req.session.siteUID }, order: [ [ 'id', 'ASC' ]], });
    return userTickets;
}

async function getTicketsForGathering(req, res) {
    const userTickets = await GatheringTicket.findAll({ where: { gathering_id: await getCurrentGatheringID(req) }, order: [ [ 'id', 'ASC' ]], });
    return userTickets;
}

// **************************************************************************************************************************************************
// Store Tables
// **************************************************************************************************************************************************
class StoreItem extends Model {}
StoreItem.init({
    gathering_id: DataTypes.INTEGER,
    quantity_start: DataTypes.INTEGER,
    quantity_left: DataTypes.INTEGER,
    name: DataTypes.STRING,
    base_price: DataTypes.FLOAT,
    description: DataTypes.STRING,
    image: DataTypes.STRING,
    is_seat: DataTypes.BOOLEAN,
    visible: DataTypes.BOOLEAN,
    locked: DataTypes.BOOLEAN,
    sale_start: DataTypes.DATE,
    sale_end: DataTypes.DATE,
}, { sequelize, modelName: 'storeItem' });

class StoreItemAddon extends Model {}
StoreItemAddon.init({
    item_id: DataTypes.INTEGER,
    gathering_id: DataTypes.INTEGER,
    name: DataTypes.STRING,
    description: DataTypes.STRING,
    quantity_start: DataTypes.INTEGER,
    quantity_left: DataTypes.INTEGER,
    quantity_limit: DataTypes.INTEGER,
    is_seat: DataTypes.BOOLEAN,
    price: DataTypes.FLOAT,
}, { sequelize, modelName: 'storeItemAddon' });

class StoreItemPricing extends Model {}
StoreItemPricing.init({
    item_id: DataTypes.INTEGER,
    gathering_id: DataTypes.INTEGER,
    price: DataTypes.FLOAT,
    price_until: DataTypes.DATE,
    item_count: DataTypes.INTEGER,
}, { sequelize, modelName: 'storeItemPricing' });

class StoreOrder extends Model {}
StoreOrder.init({
    user_id: DataTypes.INTEGER,
    gathering_id: DataTypes.INTEGER,
    paid: DataTypes.BOOLEAN,
    api_token: DataTypes.STRING,
    ipn_date: DataTypes.DATE,
    paid_date: DataTypes.DATE,
    payer_first_name: DataTypes.STRING,
    payer_last_name: DataTypes.STRING,
    payer_email: DataTypes.STRING,
    payer_address: DataTypes.STRING,
    payer_city: DataTypes.STRING,
    payer_state: DataTypes.STRING,
    payer_zip: DataTypes.STRING,
    payer_country: DataTypes.STRING,
    payer_ip: DataTypes.STRING,
    payment_type: DataTypes.STRING,
    total: DataTypes.FLOAT,
    fee: DataTypes.FLOAT,
}, { sequelize, modelName: 'storeOrder' });

class StoreOrderDetailLine extends Model {}
StoreOrderDetailLine.init({
    order_id: DataTypes.INTEGER,
    item_id: DataTypes.INTEGER,
    quantity: DataTypes.INTEGER,
    options: DataTypes.STRING,
}, { sequelize, modelName: 'storeOrderDetailLine' });

// The tickets an order created. Orders from before December 2026 have none here.
class StoreOrderTicket extends Model {}
StoreOrderTicket.init({
    order_id: DataTypes.INTEGER,
    ticket_id: DataTypes.INTEGER,
}, { sequelize, modelName: 'storeOrderTicket' });

// Orders that are paid at the door. "paid_at" is empty until the money is in. See lib/door.js.
class StoreOrderDoor extends Model {}
StoreOrderDoor.init({
    order_id: { type: DataTypes.INTEGER, unique: true },
    cents: DataTypes.INTEGER,
    paid_at: DataTypes.DATE,
    method: DataTypes.STRING, // cash or other
    received_by: DataTypes.INTEGER,
}, { sequelize, modelName: 'storeOrderDoor' });

// Tickets that an admin gave to someone. See lib/tickets.js.
class GivenTicket extends Model {}
GivenTicket.init({
    ticket_id: { type: DataTypes.INTEGER, unique: true },
    given_by: DataTypes.INTEGER,
    counted: DataTypes.BOOLEAN, // whether it was taken from the ones to sell
}, { sequelize, modelName: 'givenTicket' });

// A copy of PayPal's refunds, so the sales page doesn't have to ask for them each time.
class StoreRefund extends Model {}
StoreRefund.init({
    order_id: DataTypes.INTEGER,
    paypal_id: { type: DataTypes.STRING, unique: true },
    status: DataTypes.STRING, // completed, pending, failed or cancelled
    cents: DataTypes.INTEGER,
    fee_cents: DataTypes.INTEGER, // the part of the fee PayPal gave back
    refunded_by: DataTypes.INTEGER, // null when it was made on PayPal's own site
    refund_date: DataTypes.DATE,
}, { sequelize, modelName: 'storeRefund' });

// **************************************************************************************************************************************************
// Sponsor Table
// **************************************************************************************************************************************************
class Sponsors extends Model {}
Sponsors.init({
    company: DataTypes.STRING,
    contact: DataTypes.STRING,
    email: DataTypes.STRING,
    link: DataTypes.STRING,
    banner: DataTypes.STRING,
    button: DataTypes.STRING,
    status: DataTypes.INTEGER,
    assigned_to: DataTypes.INTEGER,
    assigned_handle: DataTypes.STRING,
}, { sequelize, modelName: 'sponsors' });

class SponsorsStatus extends Model {}
SponsorsStatus.init({
    gathering_id: DataTypes.INTEGER,
    sponsor_id: DataTypes.INTEGER,
    status: DataTypes.INTEGER,
    assigned_to: DataTypes.INTEGER,
}, { sequelize, modelName: 'sponsorsStatus' });

class SponsorsNotes extends Model {}
SponsorsNotes.init({
    gathering_id: DataTypes.INTEGER,
    sponsor_id: DataTypes.INTEGER,
    created_by: DataTypes.INTEGER,
    note: DataTypes.TEXT,
}, { sequelize, modelName: 'sponsorsNotes' });

//
// : DataTypes.DATE,
// : DataTypes.BOOLEAN,
// : DataTypes.STRING,
// : DataTypes.INTEGER,
// : DataTypes.FLOAT,
// : DataTypes.INTEGER,
// **************************************************************************************************************************************************


// Whether this visitor has a ticket for the event they are looking at.
// The ban of a user, or null.
async function findBan(user_id) {
    const user = user_id ? await User.findByPk(user_id) : null;
    return user?.steamID ? SteamBan.findOne({ where: { steam_id: user.steamID } }) : null;
}

async function hasTicket({ gatheringID, siteUID }) {
    return Boolean(siteUID && await GatheringTicket.count({ where: { gathering_id: gatheringID, user_id: siteUID } }));
}

// Adds the drinks this site doesn't have yet. Those that staff added themselves are left alone.
async function addDrinks() {
    // Sites from before the batches have the first one.
    const done = await CaffeineBatch.max('number') || (await CaffeineDrink.count() ? 1 : 0);
    for (let number = done + 1; number <= BATCHES.length; number++) {
        await sequelize.transaction(async (transaction) => {
            const known = new Set((await CaffeineDrink.findAll({ transaction })).map((drink) => drink.name.toLowerCase()));
            await CaffeineDrink.bulkCreate(BATCHES[number - 1].filter((drink) => !known.has(drink.name.toLowerCase())), { transaction });
            // Its recipe changed in 2022, and the first list still had the old amount.
            if (number === 2) await CaffeineDrink.update({ mg: 38 }, { where: { name: 'Pepsi Zero Sugar', mg: 69, oz: 12 }, transaction });
            await CaffeineBatch.create({ number }, { transaction });
        });
    }
}

// Resolves once the tables exist.
const ready = sequelize.sync().then(addDrinks);

module.exports = { sequelize,
                   ready,
                   addDrinks,
                   CaffeineBatch,
                   isAdminbySteam,
                   getCurrentGatheringID,
                   findLiveGathering,
                   findRoles,
                   refreshSession,
                   User,
                   Gathering,
                   GatheringAdmin,
                   GatheringStaff,
                   GatheringTicket,
                   GatheringNews,
                   ScheduleItem,
                   FunLink,
                   CaffeineDrink,
                   CaffeineEntry,
                   Tournament,
                   TournamentTeam,
                   TournamentPlayer,
                   Policy,
                   PolicyAgreement,
                   PolicyWitness,
                   Waiver,
                   WaiverFile,
                   WaiverPhoto,
                   SteamGame,
                   SteamGameInfo,
                   SteamGameRelease,
                   OwnedGame,
                   SteamLibrary,
                   TournamentLooking,
                   TournamentSeeding,
                   TournamentResult,
                   TournamentReport,
                   TournamentReporting,
                   CommunityTournament,
                   TournamentRound,
                   TournamentScoring,
                   TournamentSponsor,
                   TournamentTry,
                   TournamentVote,
                   TournamentVoters,
                   hasTicket,
                   findBan,
                   SteamBan,
                   GalleryPhoto,
                   Computer,
                   ComputerBrought,
                   FunLinkIcon,
                   DiscordLink,
                   DiscordRoom,
                   DiscordMove,
                   DiscordPlace,
                   DiscordRoleMember,
                   DiscordPhoto,
                   DiscordChannel,
                   DiscordAnnouncer,
                   DiscordAnnouncement,
                   DiscordScheduled,
                   DataDownload,
                   DeletionRequest,
                   DeletedUser,
                   SiteSetting,
                   GivenTicket,
                   StoreOrderDoor,
                   SitePicture,
                   SalesWebhook,
                   CleanupNotice,
                   CleanupHold,
                   SeatingRoomTemplate,
                   SeatingRoomTemplateSeat,
                   SeatingRoom,
                   SeatingSeats,
                   SeatingSeatUsers,
                   getRoomTemplates,
                   getRoomTemplateSeatsAll,
                   getRoomTemplateSeatsRoom,
                   getActiveRooms,
                   getActiveRoomSeats,
                   getActiveRoomSeatUsers,
                   getTicketsForUser,
                   getTicketsForGathering,
                   StoreItem,
                   StoreItemAddon,
                   StoreItemPricing,
                   StoreOrder,
                   StoreOrderDetailLine,
                   StoreOrderTicket,
                   StoreRefund,
                   Sponsors,
                   SponsorsStatus,
                   SponsorsNotes, };
