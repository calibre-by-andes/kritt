// The words of the meeting goal, the Workstreams and History tabs and the top line of the Case page, in the browser's language.
// Browser only (it reads /i18n.js); the pure view files take the words as an argument so Node tests import them without it.
import { ACCOUNT_RAW, browserLang, fill } from "/i18n.js";

export const accountWords = () => ({ ...ACCOUNT_RAW.en, ...(ACCOUNT_RAW[browserLang()] || {}) });
export { fill };
