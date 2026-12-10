// Side effect only: for the older suites that create users without tests/bot-fixture.ts. Every user a Store creates after this import is a
// legacy seat (see tests/legacy-users.ts). Never imported by space-wall.test.ts, spaces-ui.test.ts or bot-fixture.ts.
import { Store } from "../src/store.ts";

const mark = (store: Store, id: string) => {
  store.database.prepare("UPDATE users SET seat = 'legacy' WHERE id = ? AND seat IS NULL").run(id);
};

const proto = Store.prototype as unknown as { createUser: Store["createUser"]; upsertOidcUser: Store["upsertOidcUser"] };
const { createUser, upsertOidcUser } = proto;
proto.createUser = function (this: Store, ...args) {
  const user = createUser.apply(this, args);
  mark(this, user.id);
  return this.userById(user.id)!;
};
proto.upsertOidcUser = function (this: Store, ...args) {
  const user = upsertOidcUser.apply(this, args);
  mark(this, user.id);
  return this.userById(user.id)!;
};
