# Jagdamba admin console: setup guide

The admin console is part of the Jagdamba app itself (website and Android app). Normal users never see it.

**How to open it**
- In the app: **Profile** → tap **Jagdamba v1.0.0** at the bottom **7 times** → **Sign in with Google**.
  After an admin signs in once on a phone or browser, an **Admin console** row appears in their Profile.
- On the website you can also go straight to **https://jgdmba.netlify.app/admin**.

**Roles**
- **Super admin** (you): the Google email(s) in `ADMIN_EMAILS` on Render. Sees everything and manages the team.
  Can only be changed in Render, so nobody can lock you out from inside the app.
- **Admin**: added by a super admin in the **Team** tab, with a choice of **Users**, **Payments** or both.
  Admins can't see or change the team. Removing an admin takes effect immediately. Every change is logged.

It has these sections:

- **Users:** registered users, users active today, this week and this month, new sign-ups, a 30-day chart,
  and **users by state and city** (only state and city are stored, never exact locations).
- **Payments:** active subscriptions, payments, renewals, cancellations, refunds and revenue.
  This section shows zeros until Google Play billing launches (Phase 4).

It only ever shows **counts and totals**. Nobody's name, phone number, contacts or location is sent to it.

You'll set up five things, in this order. Each one is a few clicks.

---

## Part A. Server that never sleeps (paid, US$7/month) — later

Your Render service is **Blueprint managed**, which means `render.yaml` in the code decides its settings.
It is on the **free** plan for now, so the console may take about a minute to open after a quiet period.
The health check (`/api/health`) is already set in `render.yaml`.

When you're ready to upgrade:
1. Add a payment card in Render: profile (top right) → **Billing** → add a card.
2. In `render.yaml`, change `plan: free` to `plan: starter`, then merge that change into `main`.
   Render switches plans and starts billing US$7/month.

## Part B. Upgrade the database (paid, US$8/month base, maximum US$30)

1. Go to https://cloud.mongodb.com and open your cluster.
2. Click **Edit Configuration** (or **Upgrade**) and choose **Flex**.
3. Confirm. This can take a few minutes, so do it at a quiet time.
   Afterwards, check that the app still opens. If MongoDB shows a new connection string, update `MONGO_URL` in Render.

## Part C. Admin website

Nothing to set up: the website build adds the dashboard at `/admin` automatically.
If you created a separate Netlify project called `jagdamba-admin` earlier, it isn't needed; you can delete it
(Netlify → that project → Project configuration → Danger zone → Delete project).

## Part D. Create the Google sign-in (free)

1. Go to https://console.cloud.google.com and sign in with **the Google account you'll use as admin**.
2. At the top, click the project picker → **New project** → name it `Jagdamba Admin` → **Create**, and select it.
3. In the search bar, open **Google Auth Platform** and click **Get started**:
   - App name: `Jagdamba Admin`, support email: your email → **Next**
   - Audience: **External** → **Next**
   - Contact email: your email → **Next** → agree → **Create**
4. Go to **Audience** → under **Test users** click **Add users**, add **your own email**, and save.
   (The app stays in "Testing" mode, which is what we want, because only listed test users can sign in at all.)
5. Go to **Clients** → **Create client**:
   - Application type: **Web application**, name: `Admin console`
   - **Authorized JavaScript origins:** add `https://jgdmba.netlify.app` (no slash at the end)
   - Click **Create**.
6. Copy the **Client ID**. It looks like `123456789-abc...apps.googleusercontent.com`. This ID is not a secret.

## Part E. Tell the server who the admin is

1. In Render → **jagdamba-backend** → **Environment**, add two variables:

   | Key | Value |
   |---|---|
   | `ADMIN_GOOGLE_CLIENT_ID` | the Client ID from Part D |
   | `ADMIN_EMAILS` | your Google email, e.g. `you@gmail.com` (several emails can be separated by commas) |

2. If a variable called `CORS_ORIGINS` already exists, make sure `https://jgdmba.netlify.app` is in it.
   If it doesn't exist, don't create it.
3. Click **Save changes**. Render restarts the server.

## Open it

Go to **https://jgdmba.netlify.app/admin** and click **Sign in with Google**.

| Message | What it means |
|---|---|
| "The admin console isn't switched on yet" | Part E is missing or the server hasn't restarted yet |
| "This Google account is not allowed" | The email you signed in with isn't in `ADMIN_EMAILS` |
| Google says "Access blocked" or "origin not allowed" | Part D step 5 must say exactly `https://jgdmba.netlify.app` |
| "Waking up the server…" | The server is still on the free plan (Part A) |

---

## Admin sign-in inside the Android app (one-time)

Google only lets an Android app use Google sign-in if the app's **package name** and **signing fingerprint (SHA-1)**
are registered in the same Google Cloud project.

1. Get your laptop's SHA-1. In PowerShell:
   ```
   & "C:\Program Files\Eclipse Adoptium\jdk-21.0.13.9-hotspot\bin\keytool.exe" -list -v -keystore "$HOME\.android\debug.keystore" -alias androiddebugkey -storepass android -keypass android
   ```
   Copy the value after **SHA1:** (looks like `AB:CD:12:...`). This fingerprint isn't secret.
2. Google Cloud → **Google Auth Platform** → **Clients** → **Create client**:
   - Application type: **Android**
   - Package name: `com.jagdamba.safety`
   - SHA-1 certificate fingerprint: paste it → **Create**
   You don't copy anything from this client; the app keeps using the **Web** client ID.
3. When the app goes on Google Play, add a second Android client with the **App signing key SHA-1** from
   Play Console → Test and release → App integrity.

## Letting other admins sign in

While the Google sign-in is in **Testing**, only the **Test users** listed under Google Auth Platform → **Audience**
can sign in at all. Either add each admin's Gmail there, or click **Publish app** on the Audience page
(the console only asks for name and email, so Google doesn't require a review). Publishing doesn't let anyone in
by itself: the server still only allows super admins and the admins in your Team list.

