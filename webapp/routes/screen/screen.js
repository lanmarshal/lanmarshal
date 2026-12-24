// The big screen: a page that runs by itself on a projector or TV at the event. It only shows what visitors can see
// anyway, so the computer behind it doesn't have to be logged in.
const express = require('express');
const db = require('../database');
const { scriptJSON } = require('../../lib/util');
const { hasGallery, showPhotos } = require('../../lib/gallery');
const { outcome, listTournaments } = require('../../lib/tournaments');
const { isOn } = require('../../lib/features');
const { signPath } = require('../../lib/identity');
const { publicSchedule } = require('../schedule/schedule');
const { publicSponsors } = require('../../lib/sponsors');

const server = module.exports = express.Router();

const MAX_PHOTOS = 80;

// This event's pictures, newest first, and then those from earlier events until there are enough.
async function photosFor(gatheringID) {
    const events = (await db.Gathering.findAll({ order: [['date_start', 'DESC'], ['id', 'DESC']] })).filter(hasGallery);
    events.sort((a, b) => (b.id === gatheringID) - (a.id === gatheringID));
    const names = new Map(events.map((event) => [event.id, event.name]));
    const photos = [];
    for (const { id: gathering_id } of events) {
        if (photos.length >= MAX_PHOTOS) break;
        photos.push(...await db.GalleryPhoto.findAll({ where: { gathering_id, approved: true }, order: [['id', 'DESC']], limit: MAX_PHOTOS - photos.length }));
    }
    const eventOf = new Map(photos.map((photo) => [photo.id, names.get(photo.gathering_id)]));
    return (await showPhotos({}, photos)).map(({ id, file, by }) => ({ file, by, event: eventOf.get(id) }));
}

// The tournaments, and for those that have started also how they stand.
async function tournamentsFor(gathering_id) {
    if (!isOn('tournaments')) return [];
    const list = await listTournaments({ gathering_id, visible: true });
    const rows = new Map((await db.Tournament.findAll({ where: { id: list.map((tournament) => tournament.id) } })).map((row) => [row.id, row]));
    return Promise.all(list.map(async ({ id, name, game, kind, solo, team_size, date_start, teams, max_teams, winner, status, started, finished, open, sponsor }) => {
        const short = { id, name, game, kind, solo, team_size, date_start, teams, max_teams, winner, status, started, finished, open, sponsor: sponsor?.company };
        const row = rows.get(id);
        if (!row?.started) return short;
        const all = await db.TournamentTeam.findAll({ where: { tournament_id: id } });
        const { matches, rounds, standings, podium, scoring, ranking, entries } = await outcome(row, all);
        return { ...short, format: row.kind, names: Object.fromEntries(all.map((team) => [team.id, team.name])), matches, rounds, standings, podium, scoring, ranking, entries: scoring?.phase === 'voting' ? entries : undefined };
    }));
}

async function screenData({ gatheringID, gatheringName, gatheringCity, gatheringState, gatheringStart, gatheringStop }) {
    return {
        name: gatheringName,
        sign: signPath(),
        off: ['tournaments', 'sponsors'].filter((name) => !isOn(name)), // to leave out of the choices
        place: [gatheringCity, gatheringState].filter(Boolean).join(', '),
        start: gatheringStart,
        stop: gatheringStop,
        schedule: (await publicSchedule({ gatheringID })).items,
        tournaments: await tournamentsFor(gatheringID),
        // Without links, because nobody can click them there.
        sponsors: (await publicSponsors(gatheringID)).map(({ id, company, banner, updatedAt }) => ({ id, company, banner, updatedAt })),
        photos: await photosFor(gatheringID),
    };
}

server.get('/screen', async (req, res) => {
    res.render('screen', { layout: false, name: req.session.gatheringName, screenJSON: scriptJSON(await screenData(req.session)) });
});

// The page asks for this all the time, to keep up with changes.
server.get('/api/screen', async (req, res) => {
    res.send(await screenData(req.session));
});
