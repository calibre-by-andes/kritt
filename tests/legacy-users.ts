// The older suites were written before spaces: their second sellers stand for people who were active at the upgrade (seat 'legacy'), so those
// suites keep their single-seller world. This is a TEST FIXTURE: it writes seat='legacy' through the store right after a user is created.
// Nothing under src/ knows about it (tests/space-wall.test.ts greps src/ for any test-only seat switch), and space-wall and spaces-ui
// do not use it: they test the held default.
//
//  - Suites that build their app with tests/bot-fixture.ts get it from `setup({ legacy })`, which defaults to true.
//  - Suites that create users without that fixture import tests/legacy-seats.ts for its side effect instead.
import type { Store } from "../src/store.ts";

type Creating = Pick<Store, "createUser" | "upsertOidcUser" | "database" | "userById">;

const mark = (store: Creating, id: string) => {
  store.database.prepare("UPDATE users SET seat = 'legacy' WHERE id = ? AND seat IS NULL").run(id);
};

/** Makes every user this store creates from now on a legacy seat. */
export function legacyUsers(store: Creating): void {
  const create = store.createUser.bind(store);
  const oidc = store.upsertOidcUser.bind(store);
  store.createUser = (...args) => {
    const user = create(...args);
    mark(store, user.id);
    return store.userById(user.id)!;
  };
  store.upsertOidcUser = (...args) => {
    const user = oidc(...args);
    mark(store, user.id);
    return store.userById(user.id)!;
  };
}

