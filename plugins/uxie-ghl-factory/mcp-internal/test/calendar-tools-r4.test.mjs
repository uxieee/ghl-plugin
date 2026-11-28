import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCalendarTools, CALENDAR_PATCH_SHAPE, buildCalendarBody } from '../core/calendar-tools.mjs';

// W9 r4 calendar E tools. Fake gateways only: no network call, every id is fake.
const describe = (name, text) => text;
const schema = (shape) => ({ shape });
const guard = async (fn) => {
  try { return await fn(); } catch (error) { return { ok: false, code: 'THROWN', detail: String(error?.message ?? error) }; }
};
const LOC = 'FAKELOC000000000001';
const USER = 'FAKEUSER00000000001';
const SCHED = 'fakeschedule000000000001';
const SVC = 'fakeservice0000000000001';
const COUPON = 'fakecoupon00000000000001';
const PRICE = 'fakeprice000000000000001';

// A route table: key "METHOD path" -> handler(body, state) returning {status, json}. Records every call and the rail asked for.
function fakeGw(routes, state) {
  const calls = [];
  const rails = [];
  const gw = {
    calls, state,
    async call(method, path, body) {
      calls.push({ method, path, body: body === undefined ? undefined : structuredClone(body) });
      const h = routes[`${method} ${path}`];
      if (!h) return { status: 404, ok: false, json: { msg: 'no fixture' } };
      const r = h(body, state);
      return { status: r.status, ok: r.status >= 200 && r.status < 300, json: r.json };
    },
  };
  return { gw, calls, rails, deps: { makeGw: (o) => { rails.push(o.rail); return gw; }, state: {} } };
}
const tool = (name) => makeCalendarTools({ describe, schema, guard }).find((t) => t.name === name);
const writes = (calls) => calls.filter((c) => c.method !== 'GET');

// ---- update_calendar: calendarType ----
test('update_calendar types calendarType, proven only between round_robin and collective', () => {
  assert.ok(CALENDAR_PATCH_SHAPE.calendarType);
  assert.equal(CALENDAR_PATCH_SHAPE.calendarType.safeParse('round_robin').success, true);
  assert.equal(CALENDAR_PATCH_SHAPE.calendarType.safeParse('collective').success, true);
  assert.equal(CALENDAR_PATCH_SHAPE.calendarType.safeParse('personal').success, false);
  const stored = { calendarType: 'collective', teamMembers: [{ userId: 'U', isPrimary: true }] };
  const { body } = buildCalendarBody(stored, { calendarType: 'round_robin' });
  assert.deepEqual(body, { calendarType: 'round_robin', teamMembers: stored.teamMembers });
});

// ---- set_calendar_feature_flags ----
const flagsRoutes = {
  [`GET /calendars/location-settings/${LOC}`]: (b, s) => ({ status: 200, json: { locationId: LOC, featureFlags: { ...s.flags } } }),
  [`POST /calendars/location-settings/${LOC}/feature-flags`]: (b, s) => { s.flags = { ...b }; return { status: 201, json: {} }; },
};
test('set_calendar_feature_flags: sends all three switches, reads back on a separate GET', async () => {
  const f = fakeGw(flagsRoutes, { flags: { isServiceMenuEnabled: true, isRoomEnabled: true, isEquipmentEnabled: true } });
  const r = await tool('set_calendar_feature_flags').handler({ locationId: LOC, flags: { isServiceMenuEnabled: false }, confirm: true }, f.deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome, 'applied');
  assert.deepEqual(writes(f.calls)[0].body, { isServiceMenuEnabled: false, isRoomEnabled: true, isEquipmentEnabled: true });
  assert.equal(f.calls.at(-1).method, 'GET');
  assert.deepEqual(f.rails, ['ai']);
});
test('set_calendar_feature_flags: preview writes nothing; no-change sends nothing', async () => {
  const f = fakeGw(flagsRoutes, { flags: { isServiceMenuEnabled: true, isRoomEnabled: true, isEquipmentEnabled: true } });
  const p = await tool('set_calendar_feature_flags').handler({ locationId: LOC, flags: { isRoomEnabled: false } }, f.deps);
  assert.equal(p.data.preview, true);
  const n = await tool('set_calendar_feature_flags').handler({ locationId: LOC, flags: { isRoomEnabled: true }, confirm: true }, f.deps);
  assert.equal(n.data.outcome, 'no-change');
  assert.equal(writes(f.calls).length, 0);
});
test('set_calendar_feature_flags: refuses when a stored switch is missing (no guessed body)', async () => {
  const f = fakeGw(flagsRoutes, { flags: { isServiceMenuEnabled: true } });
  const r = await tool('set_calendar_feature_flags').handler({ locationId: LOC, flags: { isServiceMenuEnabled: false }, confirm: true }, f.deps);
  assert.equal(r.ok, false);
  assert.equal(writes(f.calls).length, 0);
});

// ---- update_schedule ----
const storedSchedule = () => ({ id: SCHED, _id: SCHED, locationId: LOC, userId: '', name: 'TEST schedule', timezone: 'Europe/London', calendarIds: ['FAKECAL1'], rules: [], createdBy: 'x', deleted: false, dateAdded: 'd', dateUpdated: 'd', __v: 0 });
const schedRoutes = {
  [`GET /calendars/schedules/${SCHED}`]: (b, s) => ({ status: 200, json: { schedule: structuredClone(s.sched) } }),
  [`PUT /calendars/schedules/${SCHED}`]: (b, s) => { s.sched = { ...s.sched, ...b, dateUpdated: 'd2' }; return { status: 200, json: {} }; },
};
test('update_schedule: sends the GET object minus read-only keys, with the patched keys, and reads back', async () => {
  const f = fakeGw(schedRoutes, { sched: storedSchedule() });
  const r = await tool('update_schedule').handler({ locationId: LOC, scheduleId: SCHED, patch: { timezone: 'America/New_York' }, confirm: true }, f.deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome, 'applied');
  const body = writes(f.calls)[0].body;
  for (const k of ['id', '_id', 'userId', 'locationId', 'createdBy', 'deleted', 'dateAdded', 'dateUpdated', '__v']) assert.ok(!(k in body), k);
  assert.deepEqual(body, { name: 'TEST schedule', timezone: 'America/New_York', calendarIds: ['FAKECAL1'], rules: [] });
  assert.deepEqual(r.data.otherKeysChanged, []);
  assert.deepEqual(f.rails, ['jwt']);
});
test('update_schedule: refuses a schedule of another location and keys outside the patch', async () => {
  const f = fakeGw(schedRoutes, { sched: { ...storedSchedule(), locationId: 'OTHERLOC' } });
  const r = await tool('update_schedule').handler({ locationId: LOC, scheduleId: SCHED, patch: { name: 'x' }, confirm: true }, f.deps);
  assert.equal(r.ok, false);
  assert.equal(writes(f.calls).length, 0);
  assert.equal(tool('update_schedule').inputSchema.shape.patch.safeParse({ rules: [] }).success, false);
});
test('update_schedule: types rules (one wday entry per day, HH:MM intervals) and refuses other shapes', () => {
  const p = tool('update_schedule').inputSchema.shape.patch;
  const ok = [{ type: 'wday', day: 'monday', intervals: [{ from: '09:00', to: '12:00' }] }];
  assert.equal(p.safeParse({ rules: ok }).success, true);
  assert.equal(p.safeParse({ rules: [{ type: 'wday', day: 1, intervals: [{ from: '09:00', to: '12:00' }] }] }).success, false);
  assert.equal(p.safeParse({ rules: [{ type: 'wday', day: 'monday', intervals: [{ from: '9', to: '12:00' }] }] }).success, false);
  assert.equal(p.safeParse({ rules: [{ ...ok[0], extra: 1 }] }).success, false);
  assert.equal(p.safeParse({ rules: [ok[0], ok[0]] }).success, false);
});
test('update_schedule: writes rules and timezone together, compares rules by type/day/intervals', async () => {
  const stored = { ...storedSchedule(), rules: [{ type: 'wday', day: 'monday', intervals: [{ from: '09:00', to: '17:00' }], id: 'r1' }] };
  const f = fakeGw(schedRoutes, { sched: stored });
  const rules = [{ type: 'wday', day: 'tuesday', intervals: [{ from: '10:00', to: '11:00' }] }];
  const r = await tool('update_schedule').handler({ locationId: LOC, scheduleId: SCHED, patch: { rules, timezone: 'America/New_York' }, confirm: true }, f.deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome, 'applied');
  assert.deepEqual(writes(f.calls)[0].body.rules, rules);
  assert.equal(r.data.changes.rules.applied, true);
  assert.equal(r.data.changes.timezone.applied, true);
  // same rules with server-added ids count as no change
  const n = await tool('update_schedule').handler({ locationId: LOC, scheduleId: SCHED, patch: { rules: [{ ...rules[0] }] }, confirm: true }, fakeGw(schedRoutes, { sched: { ...stored, rules: [{ ...rules[0], id: 'srv' }] } }).deps);
  assert.equal(n.data.outcome, 'no-change');
});

// ---- set_calendar_view_preferences ----
const features = () => ({ id: 'f1', locationId: LOC, userId: USER, calendarOnboarding: [], userTimezonePreference: { label: 'Business Timezone', value: 'business_timezone' },
  calendarFilters: { meetings: { activeView: 'calendar', userIds: [USER], calendarIds: [], groupIds: [] } }, traceId: 't' });
const featRoutes = {
  [`GET /calendars/user-settings/${LOC}/${USER}/features`]: (b, s) => ({ status: 200, json: { ...structuredClone(s.f), traceId: 't2' } }),
  'POST /calendars/user-settings/features': (b, s) => { s.f = structuredClone(b); return { status: 201, json: {} }; },
};
test('set_calendar_view_preferences: posts the full prior body with one key changed (no traceId), reads back', async () => {
  const f = fakeGw(featRoutes, { f: features() });
  const r = await tool('set_calendar_view_preferences').handler({ locationId: LOC, userId: USER, patch: { activeView: 'list' }, confirm: true }, f.deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome, 'applied');
  const body = writes(f.calls)[0].body;
  assert.ok(!('traceId' in body));
  assert.equal(body.calendarFilters.meetings.activeView, 'list');
  assert.deepEqual(body.calendarFilters.meetings.userIds, [USER]);
  assert.equal(writes(f.calls)[0].method, 'POST');
  assert.deepEqual(f.rails, ['jwt']);
});
test('set_calendar_view_preferences: timezone preference sets label and value', async () => {
  const f = fakeGw(featRoutes, { f: features() });
  const r = await tool('set_calendar_view_preferences').handler({ locationId: LOC, userId: USER, patch: { timezonePreference: { label: '(GMT-05:00) New York', value: 'America/New_York' } }, confirm: true }, f.deps);
  assert.equal(r.data.outcome, 'applied');
  assert.deepEqual(writes(f.calls)[0].body.userTimezonePreference, { label: '(GMT-05:00) New York', value: 'America/New_York' });
});
test('set_calendar_view_preferences: refuses a body of another user or location', async () => {
  const f = fakeGw(featRoutes, { f: { ...features(), userId: 'OTHER' } });
  const r = await tool('set_calendar_view_preferences').handler({ locationId: LOC, userId: USER, patch: { activeView: 'list' }, confirm: true }, f.deps);
  assert.equal(r.ok, false);
  assert.equal(writes(f.calls).length, 0);
});

// ---- set_location_calendar_language ----
const locRoutes = {
  [`GET /locations/${LOC}`]: (b, s) => ({ status: 200, json: { location: { id: LOC, calendarSettings: structuredClone(s.cs) } } }),
  [`PUT /locations/${LOC}`]: (b, s) => { s.cs = { ...s.cs, ...b }; return { status: 200, json: {} }; },
};
test('set_location_calendar_language: sends the 4-key body with only language changed', async () => {
  const f = fakeGw(locRoutes, { cs: { appStartDayOfWeek: 0, startDayOfWeek: '0', language: '', use_24hFormat: false, timezone: 'Europe/London' } });
  const r = await tool('set_location_calendar_language').handler({ locationId: LOC, language: 'es', confirm: true }, f.deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome, 'applied');
  assert.deepEqual(writes(f.calls)[0].body, { appStartDayOfWeek: '0', startDayOfWeek: '0', language: 'es', use24hFormat: false });
  assert.deepEqual(f.rails, ['ai']);
});
test('set_location_calendar_language: refuses when the stored settings lack a key of the body', async () => {
  const f = fakeGw(locRoutes, { cs: { language: '' } });
  const r = await tool('set_location_calendar_language').handler({ locationId: LOC, language: 'es', confirm: true }, f.deps);
  assert.equal(r.ok, false);
  assert.equal(writes(f.calls).length, 0);
});

// ---- update_service_price ----
const service = () => ({ _id: SVC, locationId: LOC, name: 'TEST service', payment: { amount: 0 }, variants: [{ variantId: 'v1', payment: { amount: 50 } }, { variantId: 'v2', payment: { amount: 70 } }], updatedAt: 'u', __v: 1 });
const svcRoutes = (rewrite) => ({
  [`GET /calendars/services/${SVC}`]: (b, s) => ({ status: 200, json: { service: structuredClone(s.svc) } }),
  [`PUT /calendars/services/${SVC}`]: (b, s) => { s.svc = { ...structuredClone(b), updatedAt: 'u2', __v: 2 }; if (rewrite) s.svc.variants = s.svc.variants.map((v, i) => ({ ...v, variantId: `new${i}` })); return { status: 200, json: {} }; },
});
test('update_service_price: whole document minus stamps, variants[i].payment.amount changed, read back', async () => {
  const f = fakeGw(svcRoutes(false), { svc: service() });
  const r = await tool('update_service_price').handler({ locationId: LOC, serviceId: SVC, variantIndex: 1, amount: 75, confirm: true }, f.deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome, 'applied');
  const body = writes(f.calls)[0].body;
  assert.ok(!('updatedAt' in body) && !('__v' in body));
  assert.equal(body.variants[1].payment.amount, 75);
  assert.equal(body.variants[0].payment.amount, 50);
  assert.equal(body.payment.amount, 0);
  assert.equal(r.data.variantIdsChanged, false);
  assert.deepEqual(f.rails, ['jwt']);
});
test('update_service_price: reports a variantId rewrite instead of hiding it', async () => {
  const f = fakeGw(svcRoutes(true), { svc: service() });
  const r = await tool('update_service_price').handler({ locationId: LOC, serviceId: SVC, variantIndex: 0, amount: 51, confirm: true }, f.deps);
  assert.equal(r.data.variantIdsChanged, true);
  assert.match(r.data.warning, /variantId/);
});
test('update_service_price: refuses a missing variant', async () => {
  const f = fakeGw(svcRoutes(false), { svc: service() });
  const r = await tool('update_service_price').handler({ locationId: LOC, serviceId: SVC, variantIndex: 5, amount: 1, confirm: true }, f.deps);
  assert.equal(r.ok, false);
  assert.equal(writes(f.calls).length, 0);
});

// ---- set_coupon_price_scope ----
const coupon = (over = {}) => ({ _id: COUPON, altId: LOC, altType: 'location', name: 'TEST coupon', code: 'TESTX', discountType: 'percentage', discountValue: 1,
  startDate: '2099-01-01T00:00:00.000Z', endDate: '2099-02-01T00:00:00.000Z', usageLimit: 1, usageCount: 0, productIds: ['p1'], applyToFuturePayments: false,
  status: 'scheduled', limitPerCustomer: 1, ...over });
const LIST = `/payments/coupon/list?altId=${LOC}&altType=location&limit=100&offset=0`;
const couponRoutes = {
  [`GET ${LIST}`]: (b, s) => ({ status: 200, json: { data: [structuredClone(s.c)] } }),
  'PUT /payments/coupon': (b, s) => { s.c = { ...s.c, priceIds: b.priceIds ?? undefined }; if (b.priceIds === null) delete s.c.priceIds; return { status: 200, json: {} }; },
};
test('set_coupon_price_scope: sends the coupon form with priceIds, reads back from the list', async () => {
  const f = fakeGw(couponRoutes, { c: coupon() });
  const r = await tool('set_coupon_price_scope').handler({ locationId: LOC, couponId: COUPON, priceIds: [PRICE], confirm: true }, f.deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.data.outcome, 'applied');
  assert.deepEqual(writes(f.calls)[0].body, { id: COUPON, altId: LOC, altType: 'location', name: 'TEST coupon', code: 'TESTX', discountType: 'percentage', discountValue: 1,
    limitPerCustomer: 1, usageLimit: 1, applyToFuturePayments: false, productIds: ['p1'], startDate: '2099-01-01T00:00:00.000Z', endDate: '2099-02-01T00:00:00.000Z', priceIds: [PRICE] });
  assert.deepEqual(f.rails, ['jwt']);
});
test('set_coupon_price_scope: clearing sends priceIds null (an empty array is refused 422)', async () => {
  const f = fakeGw(couponRoutes, { c: coupon({ priceIds: [PRICE] }) });
  const r = await tool('set_coupon_price_scope').handler({ locationId: LOC, couponId: COUPON, priceIds: [], confirm: true }, f.deps);
  assert.equal(r.data.outcome, 'applied');
  assert.equal(writes(f.calls)[0].body.priceIds, null);
});
test('set_coupon_price_scope: refuses a coupon that is not scheduled', async () => {
  const f = fakeGw(couponRoutes, { c: coupon({ status: 'active' }) });
  const r = await tool('set_coupon_price_scope').handler({ locationId: LOC, couponId: COUPON, priceIds: [PRICE], confirm: true }, f.deps);
  assert.equal(r.ok, false);
  assert.equal(writes(f.calls).length, 0);
});

test('every r4 write tool previews by default: one or more reads, no write', async () => {
  const cases = [
    ['set_calendar_feature_flags', flagsRoutes, { flags: { isServiceMenuEnabled: true, isRoomEnabled: true, isEquipmentEnabled: true } }, { flags: { isServiceMenuEnabled: false } }],
    ['update_schedule', schedRoutes, { sched: storedSchedule() }, { scheduleId: SCHED, patch: { name: 'y' } }],
    ['set_calendar_view_preferences', featRoutes, { f: features() }, { userId: USER, patch: { activeView: 'list' } }],
    ['set_location_calendar_language', locRoutes, { cs: { appStartDayOfWeek: '0', startDayOfWeek: '0', language: '', use24hFormat: false } }, { language: 'es' }],
    ['update_service_price', svcRoutes(false), { svc: service() }, { serviceId: SVC, variantIndex: 0, amount: 9 }],
    ['set_coupon_price_scope', couponRoutes, { c: coupon() }, { couponId: COUPON, priceIds: [PRICE] }],
  ];
  for (const [name, routes, state, args] of cases) {
    const f = fakeGw(routes, state);
    const r = await tool(name).handler({ locationId: LOC, ...args }, f.deps);
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r)}`);
    assert.equal(r.data.preview, true, name);
    assert.equal(writes(f.calls).length, 0, name);
  }
});
