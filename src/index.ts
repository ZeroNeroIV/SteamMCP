import express from "express";
import { loadConfig } from "./config.js";
import { createHttpApp } from "./http.js";

const cfg = loadConfig();
if (process.env.VERCEL && !cfg.authToken) {
  throw new Error("MCP_AUTH_TOKEN is required when running on Vercel");
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(createHttpApp(cfg));

export default app;
