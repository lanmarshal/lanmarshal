// Which gallery pictures people may see, for the gallery and the big screen.
const db = require('../routes/database');

// A hidden event that isn't over is still being planned, so it has no gallery yet.
const hasGallery = (gathering) => Boolean(gathering && (gathering.visible || (gathering.date_stop && gathering.date_stop < new Date())));

// Pictures waiting for approval have no approved_by. When staff hide a picture again, it says who hid it.
const isHidden = (photo) => !photo.approved && photo.approved_by !== null;

// What the page needs to know about some pictures. Leaves out the ones this visitor may not see.
async function showPhotos(session, photos) {
    const allowed = photos.filter((photo) => photo.approved || session.isStaff || (session.siteUID && photo.user_id === session.siteUID));
    const names = new Map((await db.User.findAll({ attributes: ['id', 'name'], where: { id: allowed.map((photo) => photo.user_id) } })).map((user) => [user.id, user.name]));
    const authors = new Map((await db.DiscordPhoto.findAll({ where: { photo_id: allowed.filter((photo) => !photo.user_id).map((photo) => photo.id) } })).map((row) => [row.photo_id, `${row.author} (Discord)`]));
    return allowed.map((photo) => ({
        id: photo.id,
        file: photo.file,
        by: names.get(photo.user_id) || authors.get(photo.id) || 'Unknown',
        date: photo.createdAt,
        approved: photo.approved,
        hidden: isHidden(photo),
        removable: Boolean(session.isStaff || (session.siteUID && photo.user_id === session.siteUID)),
    }));
}

module.exports = { hasGallery, isHidden, showPhotos };
