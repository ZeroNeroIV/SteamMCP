import { loadConfig } from "./config.js";
import { createHttpApp } from "./http.js";

const app = createHttpApp(loadConfig());

export default app;
