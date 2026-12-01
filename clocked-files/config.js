// Paste your own Firebase web config here (Firebase console > Project settings > Your apps > Web app).
export const firebaseConfig = {
  apiKey: "AIzaSyATsDDVLnatVJjUD1By2nlpJdhL5EL05lg",
  authDomain: "clocked-526aa.firebaseapp.com",
  projectId: "clocked-526aa",
  messagingSenderId: "847418862593",
  appId: "1:847418862593:web:1205d7ea5ba40714e92400"
};

// Web push key: Project settings > Cloud Messaging > Web Push certificates > Generate key pair. Paste the "Key pair" value.
export const vapidKey = "BPbRS6EF2-_e6ZJeAMYY2t32HeAKOoJPOy2QKVMOhGtlKIj-j-HGIJPWbVq5aTy1LCX99CzIe6iezJBNXIF9YRM";

// Game settings. The push sender (push/) reads these too, so the notification
// always goes out at the drop time. After changing them, redeploy both the site and the push sender.
export const GAME = {
  launch: [2026, 11, 28],   // year, month, day of Drop 1 (Cairo time)
  timezone: "Africa/Cairo",
  questions: 20,
  seconds: 60,
  windowMinutes: 5,         // minutes after the drop that count as "on time"
  earliest: 15 * 60,        // earliest drop, minutes after midnight (15:00)
  latest: 21 * 60 + 45      // latest drop (21:45)
};

// The Cloudflare Worker that hands out the daily questions and grades the answers.
export const API = "https://clocked.aly-kassem210.workers.dev";

// The admin accounts (Aly and Youssef). They see the admin dashboard, get new-player alerts and can set quiz times.
export const ADMINS = ["hKCGzhcrEDN9hrLy0ufGVzigmlk1", "vkhr65GO6TOssb8j0azdo47BAAE3"];
