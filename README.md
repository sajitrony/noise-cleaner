# নয়েস ক্লিনার · Noise Cleaner

অডিওর পেছনের শব্দ (ফ্যান, হিস, রাস্তার আওয়াজ) কমানোর ছোট একটা ওয়েব টুল। সব কাজ ব্রাউজারেই হয়, কোনো সার্ভার নেই, ফাইল কোথাও আপলোড হয় না।

A small web tool that removes background noise from audio. It runs fully in the browser; no server, nothing is uploaded.

## কী করা যায় · Features
- অডিও/ভিডিও ফাইল দিন (MP3, WAV, M4A, OGG, WEBM, MP4…) অথবা মাইক দিয়ে রেকর্ড করুন
- দুই পদ্ধতি: **AI (RNNoise)** কথার জন্য সেরা; **স্পেকট্রাল গেট** একটানা হিস বা গানের জন্য
- কতটা কমাবে তা স্লাইডারে ঠিক করুন, আওয়াজ সমান করার অপশন
- আগে আর পরে শুনে তুলনা করুন, পরিষ্কার অডিও WAV (48 kHz, 16-bit) হিসেবে ডাউনলোড করুন
- সর্বোচ্চ ৩০ মিনিটের ফাইল (বেশি লম্বা হলে ভাগ করে দিন)

## ফাইলগুলো · Files
| File | কী আছে |
|---|---|
| `index.html`, `style.css` | পেজ আর ডিজাইন (মোবাইলেও চলে) |
| `app.js` | ফাইল পড়া, রেকর্ড, 48 kHz-এ রূপান্তর, প্লেয়ার, ডাউনলোড |
| `worker.js` | ভারী কাজ আলাদা থ্রেডে চালায়, যাতে পেজ আটকে না যায় |
| `dsp.js` | নয়েস কমানোর মূল কোড (RNNoise + স্পেকট্রাল গেট) আর WAV বানানো |
| `vendor/rnnoise.js` | [@shiguredo/rnnoise-wasm](https://github.com/shiguredo/rnnoise-wasm) 2025.1.5 (Apache-2.0) |
| `vendor/rnnoise-wasm-a.js`, `-b.js` | RNNoise-এর WASM দুই ভাগে রাখা (GitHub-এর ওয়েব আপলোডে বড় ফাইল এড়াতে) |
| `.nojekyll` | GitHub Pages যেন ফাইলগুলো যেমন আছে তেমন দেখায় |

## GitHub Pages-এ চালানো · Hosting on GitHub Pages
1. GitHub-এ একটা **public** রিপো বানান (ফ্রি অ্যাকাউন্টে Pages-এর জন্য public লাগে), যেমন `noise-cleaner`।
2. এই ফোল্ডারের সব ফাইল রিপোর মূল জায়গায় (root) রাখুন, `vendor/` ফোল্ডারসহ।
3. রিপোর **Settings → Pages** এ যান। **Source: Deploy from a branch**, **Branch: main**, ফোল্ডার **/(root)**, তারপর Save।
4. এক-দুই মিনিট পর টুলটা চালু হবে: `https://<username>.github.io/noise-cleaner/`

কোড বদলালে শুধু রিপোতে নতুন ফাইল দিন (commit), Pages নিজেই আপডেট হয়।

### পরে নিজের ডোমেইন চাইলে · Custom domain (optional)
ধরুন `noise.oceanxbd.com`:
1. রিপোর রুটে `CNAME` নামে একটা ফাইল রাখুন, ভেতরে শুধু `noise.oceanxbd.com`।
2. ডোমেইনের DNS-এ একটা রেকর্ড যোগ করুন: টাইপ **CNAME**, নাম **noise**, মান **`<username>.github.io`**।
3. Settings → Pages → Custom domain-এ ডোমেইনটা লিখে Save করুন, DNS কাজ করলে **Enforce HTTPS** চালু করুন।

## নিজের কম্পিউটারে চালানো · Run locally
মডিউল আর ওয়ার্কার `file://` দিয়ে চলে না, একটা ছোট সার্ভার লাগে:
```
npx serve .
```
তারপর ব্রাউজারে দেখানো ঠিকানাটা খুলুন। মাইক শুধু `https` বা `localhost`-এ চলে।

## টেস্ট · Test result (2026-12-30)
একটা কৃত্রিম কণ্ঠের সাথে পিংক নয়েস আর ১২০ Hz হাম মিশিয়ে টেস্ট করা হয়েছে: শুধু নয়েসের অংশ −৩৬ dB থেকে −৮১ dB-এ নেমেছে, ৮.৬ সেকেন্ডের অডিও ১-২ সেকেন্ডে হয়েছে। RNNoise-এর ৯৬০ স্যাম্পল দেরি ঠিক করা আছে, তাই আগে-পরে মিলিয়ে মেশানো যায়।
