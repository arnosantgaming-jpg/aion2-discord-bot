// Cloudflare Worker entry point. The logic lives in app.js (shared with the tests).
import app from './app.js';

export default {
  fetch: (request, env, ctx) => app.handleRequest(request, env, ctx),
  scheduled: (_event, env, ctx) => ctx.waitUntil(app.runCron(env)),
};
