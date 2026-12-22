import { initBotId } from "botid/client/core";

// Exactly the two routes the server checks (src/server/services/bot-check.ts). Nothing else is protected.
initBotId({
  protect: [
    { path: "/api/auth/signup", method: "POST" },
    { path: "/api/auth/login", method: "POST" },
  ],
});
