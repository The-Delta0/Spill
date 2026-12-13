# spill. — anonymous confession wall

Crushes, tea, rants & shoutouts. No accounts, no names, no trace.

This guide takes you from the zip file to a live website on **Vercel**, step by step, using only your web browser.
It takes about 20–30 minutes. You will need the file **`spill-secrets.txt`**, which came separately from this folder.

---

## What you'll set up

| Service | What it does | Cost |
|---|---|---|
| **GitHub** | Stores the code | Free |
| **Vercel** | Runs the website | Free (Hobby plan) |
| **Neon** (inside Vercel) | The database that stores confessions | Free plan |
| **Resend** *(optional)* | Sends the "new confession" emails | Free plan |
| **Anthropic** *(optional)* | Smarter AI moderation bot | Pay-as-you-go, needs credit |

The site works without the two optional ones. Without them, the bot runs on its built-in rules and emails aren't sent.

---

## Step 1 — Unzip the project

Double-click `spill-confession-wall.zip`. You'll get a folder called **`spill`**.

## Step 2 — Put the code on GitHub

1. Go to https://github.com and sign up or log in.
2. Click the **+** at the top right → **New repository**.
3. Name it `spill`, choose **Private**, and click **Create repository**.
4. On the next page, click the link **"uploading an existing file"**.
5. Open the `spill` folder in Finder, select **everything inside it** (`Cmd + A`), and drag it into the GitHub page.
   *(Drag what's inside the folder, not the folder itself: `server.js`, `package.json`, `vercel.json`, and the `lib`, `public` and `scripts` folders should all appear.)*
6. Click **Commit changes** at the bottom.

## Step 3 — Create the Vercel project

1. Go to https://vercel.com/signup and choose **Continue with GitHub**.
2. Click **Add New… → Project**.
3. Find your `spill` repo and click **Import**. If you don't see it, click **Adjust GitHub App Permissions** and give Vercel access to that repo.
4. **Framework Preset** should say **Express**. Leave the build settings alone.
5. Open **Environment Variables**. Open `spill-secrets.txt`, copy the whole block between the lines, and paste it into the **Key** box. Vercel splits it into separate variables by itself. You should see `ADMIN_USER`, `ADMIN_PASSWORD_HASH`, `SESSION_SECRET`, `CRON_SECRET` and `NOTIFY_EVERY_MIN`.
6. Click **Deploy** and wait for it to finish.

> ⚠️ The site will show an error at this point. That's expected, because it has no database yet. That's the next step.

## Step 4 — Add the database

1. In your Vercel project, open the **Storage** tab.
2. Click **Create Database** → choose **Neon** (Serverless Postgres) → **Continue**.
3. Pick the **free** plan and the region closest to you, give it a name like `spill-db`, and click **Create**.
4. When it asks which project to connect, choose `spill` with **all environments** ticked, and click **Connect**.
   This adds a `DATABASE_URL` variable to your project automatically.
5. Go to the **Deployments** tab → click **⋯** on the top deployment → **Redeploy** → **Redeploy**.

The site creates its tables on its own the first time it runs.

## Step 5 — Test it

1. Open your site: click **Visit**, or use the address shown on the project page (something like `spill-xxxx.vercel.app`).
2. Post a test confession. It should appear on the wall.
3. Go to `your-address.vercel.app/admin`, and log in with **Drazhen** and your password.
4. Delete the test post from the **Live** tab.

## Step 6 — Tell the site its own address

Emails need this to put the right link in.

1. **Settings → Environment Variables → Add**.
2. Key: `SITE_URL`. Value: your full address, e.g. `https://spill-xxxx.vercel.app` (no slash at the end).
3. **Save**, then **Deployments → ⋯ → Redeploy**.

> 💡 Any time you add or change an environment variable, you have to **Redeploy** for it to take effect.

## Step 7 (optional) — Email notifications with Resend

1. Sign up at https://resend.com.
2. **API Keys → Create API Key** (permission: *Sending access*). Copy the key; it starts with `re_`.
3. In Vercel, add `RESEND_API_KEY` = that key, then **Redeploy**.
4. **For testing:** emails can only go to the address you signed up to Resend with.
5. **To email everyone:** you need your own domain.
   - In Resend, go to **Domains → Add Domain** and enter it.
   - Resend shows a few DNS records. Copy them into your domain's DNS settings (where you bought the domain).
   - Click **Verify**. It can take a few minutes up to a few hours.
   - Then add `MAIL_FROM` in Vercel, e.g. `spill. <hello@yourdomain.com>`, and **Redeploy**.

How notifications work:
- People type their email in the box on the wall and confirm by clicking the email they get. This stops anyone signing someone else up.
- New confessions are bundled into one email at most every 15 minutes (change it with `NOTIFY_EVERY_MIN`).
- A post never triggers an instant email, so the timing can't give away who posted.
- A daily check (Vercel Cron) also sends anything still waiting and cleans up old data.

## Step 8 (optional) — Smarter AI moderation

1. Go to https://console.anthropic.com, sign up, and add some credit under **Billing**.
2. **API Keys → Create Key**, and copy it.
3. In Vercel, add `ANTHROPIC_API_KEY` = that key, then **Redeploy**.

The mod panel's **Status** box will now say *AI moderation: ON ✅*.

## Step 9 (optional) — Your own domain

In Vercel: **Settings → Domains → Add**, type your domain, and follow the DNS instructions it shows. Afterwards, update `SITE_URL` to the new address and redeploy.

---

## Making changes later

Edit a file on GitHub: open it → pencil icon → **Commit changes**. Vercel redeploys automatically within about a minute.

## Changing the admin password

Your current password has been typed into a chat, so it's worth changing once you're live.

1. Install Node.js from https://nodejs.org.
2. In Terminal, run these from inside the `spill` folder:
   ```
   npm install
   npm run hash-password -- "your new password"
   ```
3. Copy the line it prints. In Vercel, edit `ADMIN_PASSWORD_HASH` to that value and **Redeploy**.

## Testing on your own computer (optional)

1. Install Node.js 22 from https://nodejs.org.
2. Copy the contents of `spill-secrets.txt` into a new file called `.env` inside the `spill` folder.
3. Run these commands:
   ```
   npm install
   npm start
   ```
4. Open http://localhost:3000.

Without `DATABASE_URL`, a local test database is used, saved in a `data` folder. Emails are printed in Terminal instead of sent.

---

## How the anonymity works

- The database stores **no** IP addresses, devices, cookies or accounts with confessions. Not even you can see who posted, and neither could a hacker who stole the database.
- To stop spam, each visitor's IP is turned into a scrambled code using a secret key that changes every day. Codes are deleted after 24 hours and are never linked to a post.
- Post times are rounded to 5 minutes, and emails are batched, so timing can't reveal who posted.
- There are no analytics, trackers or ad scripts. A strict security policy blocks injected code. The admin login uses a scrambled (hashed) password, signed cookies, brute-force limits and CSRF protection.
- **Keep it that way on Vercel:** don't turn on Vercel *Web Analytics* or *Speed Insights* for this project.
- **Honest limit:** Vercel itself sees visitor IPs in its network logs, like any host. On the free plan, Vercel keeps runtime logs for only a short time, and this app never writes IPs to them.

## Using the mod panel (`/admin`)

- **Needs review:** posts the bot wasn't sure about, and anything with 3+ reports. You can approve, reject, edit or delete.
- **Live:** you can hide, pin (up to 3 show at the top), edit or delete.
- **Blocked by bot:** spam the bot rejected. It's kept 7 days so you can rescue anything wrongly blocked.
- **Approval mode:** every post waits for you before going live.
- **Posting open:** turn it off to freeze the wall.
- **Extra banned words:** comma-separated. Use it for nicknames of people being targeted, new slang, and so on.
- **Log out:** signs you out on every device.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Something broke on our side" | Check the database is connected (Storage tab) and that you redeployed afterwards. |
| Can't log in to /admin | Check `ADMIN_USER` and `ADMIN_PASSWORD_HASH` in Vercel match `spill-secrets.txt` exactly, then redeploy. After 5 wrong tries, wait 15 minutes. |
| No emails arriving | Check `RESEND_API_KEY`, and whether your domain is verified. Look in spam. Without a domain, emails only reach your own Resend address. |
| See the actual error | Vercel → project → **Logs**. |
