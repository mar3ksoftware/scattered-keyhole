import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { StarredStore } from './starred-store';

describe('StarredStore', () => {
  test('star/unstar/list', () => {
    const db = new Database(':memory:');
    const store = new StarredStore(db);
    store.star('u1', 'm1', 'g1');
    expect(store.isStarred('u1', 'm1')).toBe(true);
    const list = store.list('u1');
    expect(list.length).toBe(1);
    expect(list[0]?.messageId).toBe('m1');
    store.unstar('u1', 'm1');
    expect(store.isStarred('u1', 'm1')).toBe(false);
    expect(store.list('u1').length).toBe(0);
    store.destroy();
  });
});
