// Fills in every element that has data-seat-count="room id", such as "152 seats, 2 for staff, 65 taken".
// data: { seats, people, isTemplate }. Nobody sits in a template, so it has no taken count.
function showSeatCounts(data) {
    for (const element of document.querySelectorAll('[data-seat-count]')) {
        const roomID = element.dataset.seatCount;
        const seats = data.seats.filter((seat) => seat.room_id == roomID && seat.sittable);
        const staff = seats.filter((seat) => seat.staff).length;
        const parts = [`${seats.length} ${seats.length === 1 ? 'seat' : 'seats'}`];
        if (staff) parts.push(`${staff} for staff`);
        if (!data.isTemplate) parts.push(`${data.people.filter((person) => person.room_id == roomID).length} taken`);
        element.textContent = parts.join(', ');
    }
}
