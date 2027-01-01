import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GroupInfo, GroupInfoJson } from '../types';
import {
  applyGroupSelfDestruct,
  applyGroupUpdated,
  buildGroupCreatePayload,
  canCreateGroup,
  canSaveGroupEdit,
  isValidGroupDescription,
  isValidGroupName,
  normalizeGroupInfo,
  parseSelfDestructForm,
  selfDestructChip,
  selfDestructCountdown,
  toLocalInputValue,
} from './group-meta';

const GROUP: GroupInfo = {
  groupId: 'grp-1',
  name: 'Team',
  description: '',
  disappearing: 0,
  persistent: false,
  topology: 'mesh',
  members: [{ userId: 'u1', username: 'alice', isAdmin: true }],
  createdBy: 'alice',
  createdAt: 1,
};

test('group name rules: 1..50 after trimming', () => {
  assert.equal(isValidGroupName(''), false);
  assert.equal(isValidGroupName('   '), false, 'whitespace-only names are invalid');
  assert.equal(isValidGroupName('Team'), true);
  assert.equal(isValidGroupName('a'.repeat(50)), true);
  assert.equal(isValidGroupName('a'.repeat(51)), false);
  assert.equal(isValidGroupName('  Team  '), true, 'validation trims first');
});

test('group description rules: 0..256, empty allowed', () => {
  assert.equal(isValidGroupDescription(''), true);
  assert.equal(isValidGroupDescription('x'.repeat(256)), true);
  assert.equal(isValidGroupDescription('x'.repeat(257)), false);
});

test('Save stays disabled until both fields pass', () => {
  assert.equal(canSaveGroupEdit('Team', ''), true);
  assert.equal(canSaveGroupEdit('', 'desc'), false);
  assert.equal(canSaveGroupEdit('Team', 'x'.repeat(257)), false);
  assert.equal(canSaveGroupEdit('a'.repeat(51), 'desc'), false);
});

test('create keeps Submit enabled with an empty description', () => {
  assert.equal(canCreateGroup('Team', ''), true);
  assert.equal(canCreateGroup('', ''), false, 'the name still gates creation');
  assert.equal(canCreateGroup('Team', 'x'.repeat(257)), false);
});

test('normalizeGroupInfo defaults the Tier-3 fields for old servers', () => {
  const json: GroupInfoJson = {
    groupId: 'grp-1',
    name: 'Team',
    members: [],
    createdBy: 'alice',
    createdAt: 1,
  };
  const normalized = normalizeGroupInfo(json);
  assert.equal(normalized.description, '');
  assert.equal(normalized.disappearing, 0);

  const full = normalizeGroupInfo({ ...json, description: 'Notes', disappearing: 86_400 });
  assert.equal(full.description, 'Notes');
  assert.equal(full.disappearing, 86_400);
});

test('group:updated applies full state and preserves everything else', () => {
  const next = applyGroupUpdated([GROUP], {
    groupId: 'grp-1',
    name: 'Renamed',
    description: 'Now with notes',
  });
  assert.equal(next[0]?.name, 'Renamed');
  assert.equal(next[0]?.description, 'Now with notes');
  assert.equal(next[0]?.disappearing, GROUP.disappearing);
  assert.deepEqual(next[0]?.members, GROUP.members);
});

test('normalizeGroupInfo defaults topology to mesh for old servers', () => {
  const json: GroupInfoJson = {
    groupId: 'grp-1',
    name: 'Team',
    members: [],
    createdBy: 'alice',
    createdAt: 1,
  };
  assert.equal(normalizeGroupInfo(json).topology, 'mesh');
  assert.equal(normalizeGroupInfo({ ...json, topology: 'sfu' }).topology, 'sfu');
});

test('group:updated applies topology without dropping the other fields', () => {
  const next = applyGroupUpdated([GROUP], {
    groupId: 'grp-1',
    name: 'Team',
    description: '',
    topology: 'sfu',
  });
  assert.equal(next[0]?.topology, 'sfu');
  assert.deepEqual(next[0]?.members, GROUP.members);
});

test('group:updated keeps topology when an old server omits it', () => {
  const next = applyGroupUpdated([GROUP], {
    groupId: 'grp-1',
    name: 'Team',
    description: '',
  });
  assert.equal(next[0]?.topology, 'mesh');
});

test('group:create payload carries the chosen topology', () => {
  assert.deepEqual(buildGroupCreatePayload('Team', ['bob'], undefined, false, 'mesh'), {
    name: 'Team',
    members: ['bob'],
    topology: 'mesh',
  });
  assert.equal(buildGroupCreatePayload('Team', ['bob'], 'Notes', true, 'sfu').topology, 'sfu');
});

test('group:updated for an unknown group is ignored', () => {
  const input = [GROUP];
  const next = applyGroupUpdated(input, {
    groupId: 'ghost',
    name: 'Nope',
    description: 'Nope',
  });
  // Same reference: the reducer can skip the state swap.
  assert.equal(next, input);
});

// ── Item 15.2: self-destruct ──

test('group:selfdestruct:changed applies both rules and preserves the rest', () => {
  const next = applyGroupSelfDestruct([GROUP], {
    groupId: 'grp-1',
    destroyAt: 1_700_000_000_000,
    idleDays: 7,
  });
  assert.equal(next[0]?.destroyAt, 1_700_000_000_000);
  assert.equal(next[0]?.idleDays, 7);
  assert.equal(next[0]?.name, GROUP.name);
  assert.deepEqual(next[0]?.members, GROUP.members);
});

test('group:selfdestruct:changed clears both rules with nulls', () => {
  const active: GroupInfo = { ...GROUP, destroyAt: 1_700_000_000_000, idleDays: 3 };
  const next = applyGroupSelfDestruct([active], {
    groupId: 'grp-1',
    destroyAt: null,
    idleDays: null,
  });
  assert.equal(next[0]?.destroyAt, null);
  assert.equal(next[0]?.idleDays, null);
});

test('group:selfdestruct:changed for an unknown group keeps the reference', () => {
  const input = [GROUP];
  const next = applyGroupSelfDestruct(input, { groupId: 'ghost', destroyAt: 1, idleDays: null });
  assert.equal(next, input);
});

test('countdown formats the largest two non-zero units', () => {
  const now = 1_700_000_000_000;
  assert.equal(selfDestructCountdown(now + 90 * 86_400_000 + 3_600_000, now), '90d 1h');
  assert.equal(selfDestructCountdown(now + 5 * 3_600_000 + 10 * 60_000, now), '5h 10m');
  assert.equal(selfDestructCountdown(now + 45 * 60_000, now), '45m');
  assert.equal(selfDestructCountdown(now + 30_000, now), '30s');
  assert.equal(selfDestructCountdown(now - 5_000, now), '0s', 'a passed deadline reads 0s');
});

test('header chip: deadline outranks idle, idle alone still shows, off = null', () => {
  const now = 1_700_000_000_000;
  const both = selfDestructChip({ destroyAt: now + 86_400_000, idleDays: 7 }, now);
  assert.equal(both?.text, '🔥 1d 0h');
  assert.equal(both?.title, 'Room will self-destruct in 1d 0h');

  const idleOnly = selfDestructChip({ destroyAt: null, idleDays: 7 }, now);
  assert.equal(idleOnly?.text, '🔥 idle 7d');
  assert.equal(idleOnly?.title, 'Room will self-destruct after 7 idle days');

  assert.equal(selfDestructChip({ destroyAt: null, idleDays: null }, now), null);
  assert.equal(selfDestructChip({}, now), null, 'absent fields (old servers) = no chip');
});

test('self-destruct form parse: empty clears, bad input never silently clears', () => {
  const now = 1_700_000_000_000;

  // Both empty = clear both rules (a valid, intentional action).
  assert.deepEqual(parseSelfDestructForm('', '', now), { destroyAt: null, idleDays: null });

  // Valid values parse to wire numbers; idle 0 reads as a clear.
  const future = toLocalInputValue(now + 86_400_000);
  const parsed = parseSelfDestructForm(future, '7', now);
  assert.equal(parsed?.idleDays, 7);
  assert.equal(parsed?.destroyAt, Math.floor((now + 86_400_000) / 60_000) * 60_000);
  assert.equal(parseSelfDestructForm('', '0', now)?.idleDays, null);

  // Invalid: past deadline, beyond horizon, idle out of range or fractional.
  assert.equal(parseSelfDestructForm(toLocalInputValue(now - 60_000), '', now), null);
  assert.equal(parseSelfDestructForm(toLocalInputValue(now + 401 * 86_400_000), '', now), null);
  assert.equal(parseSelfDestructForm('', '400', now), null);
  assert.equal(parseSelfDestructForm('', '1.5', now), null);
  assert.equal(parseSelfDestructForm('', '-1', now), null);
  assert.equal(parseSelfDestructForm('not-a-date', '', now), null);
});

test('toLocalInputValue round-trips through new Date to the same minute', () => {
  const ms = 1_700_000_000_000;
  const parsed = new Date(toLocalInputValue(ms)).getTime();
  assert.equal(parsed, Math.floor(ms / 60_000) * 60_000);
});
