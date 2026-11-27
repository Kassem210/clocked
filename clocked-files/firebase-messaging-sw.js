// Background notifications. The page registers this file with its Firebase config in the address,
// so the config only lives in config.js.
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

const config = JSON.parse(new URL(self.location.href).searchParams.get("config") || "{}");
firebase.initializeApp(config);
// The server sends a "notification" message, which Firebase shows by itself
// and opens the site when tapped. Nothing else is needed here.
firebase.messaging();
