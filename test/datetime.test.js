const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = vm.createContext({ document: { addEventListener() {} } });
vm.runInContext(fs.readFileSync(path.join(__dirname, '../webapp/static/js/datetime.js'), 'utf8'), page);
// Built inside the page's context, from local time.
const countdown = (now, end) => vm.runInContext(`formatCountdown(new Date('${end}'), new Date('${now}'))`, page);

test('counts down in calendar units, leaving out the ones not needed', () => {
    assert.equal(countdown('2026-01-10T12:00:00', '2027-03-13T16:05:06'), '1y 2mo 3d 4h 5m 6s');
    assert.equal(countdown('2026-01-10T12:00:00', '2026-01-10T12:00:09'), '9s');
    assert.equal(countdown('2026-01-10T12:00:00', '2026-01-11T12:00:00'), '1d 0h 0m 0s');
    assert.equal(countdown('2026-01-31T12:00:00', '2026-03-01T12:00:00'), '1mo 1d 0h 0m 0s');
    assert.equal(countdown('2026-12-22T12:00:00', '2027-01-21T12:00:00'), '30d 0h 0m 0s');
});

test('is empty once the moment has passed', () => {
    assert.equal(countdown('2026-01-10T12:00:00', '2026-01-10T12:00:00'), '');
    assert.equal(countdown('2026-01-10T12:00:00', '2025-01-10T12:00:00'), '');
});
