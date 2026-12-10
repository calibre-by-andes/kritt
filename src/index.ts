import { loadConfig } from "./config.ts";
import { createApp } from "./server.ts";

const config = loadConfig();
const app = createApp(config);
const port = await app.listen(config.port);
console.log(`Kritt listening on http://localhost:${port}`);
console.log(`Speech: ${app.adapters.stt}. Language model: ${app.adapters.llm}.`);
