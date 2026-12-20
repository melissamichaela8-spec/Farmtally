# Farm Tally cloud sync setup

Farm Tally stays available offline. Cloud sync requires a separate **Supabase project**.

## What you need to do

1. Create a Supabase project in your account.
2. In Supabase SQL Editor, run [supabase-schema.sql](supabase-schema.sql). It enables per-user security and prevents accidental overwrites across devices.
3. In Authentication > Providers, enable **Email** (email OTP / magic link).
4. In Authentication > URL Configuration, set Site URL to `https://melissamichaela8-spec.github.io/Farmtally/` and add that URL to Redirect URLs.
5. Find your project URL and **publishable/anon key** under Project Settings > API. Do **not** use the secret/service_role key.
6. Add your public project URL and publishable key to `cloud-config.js` in this repository, using the template already there.
7. Open Farm Tally > Settings and sign in with the **same email address** on both devices.
8. On the phone holding your real farms, export a JSON backup, then choose **Upload this device to cloud**. On the tablet, choose **Use cloud data on this device**. Existing local counts are not replaced unless you confirm.

## Important details

- GitHub Pages hosts a public website. The database protects each signed-in user's private farm counts with Supabase Row Level Security.
- The project URL and publishable/anon key are safe to put in frontend code. Never publish service_role/secret API keys.
- Data sync happens only while both devices are online and signed in. Local edits continue to save offline.
- If the server has a newer revision, Farm Tally blocks the save, asks you to choose between your local copy and the cloud copy, and retains local data until you decide.
- Don't clear browser data or remove the app before exporting a backup.

## Use email codes instead of redirect links

The Farm Tally sign-in screen accepts a six-digit email code directly without following a redirect link. To make Supabase send the code rather than a Magic Link:

1. Open [Supabase Authentication email templates](https://supabase.com/dashboard/project/wkdxbramkyjkvihshbwd/auth/templates).
2. Open the **Magic Link** template. Replace its body with:

   `<h2>Your Farm Tally sign-in code</h2><p>Enter this code in Farm Tally:</p><p><strong>{{ .Token }}</strong></p><p>If you did not request this code, ignore this email.</p>`

3. Save the template. If your first sign-in sends a **Confirm signup** email rather than Magic Link, set that template to use `{{ .Token }}` too, or confirm the signup once.
4. In Farm Tally > Settings > Cloud sync, enter your email, tap **Send sign-in code**, then enter the six digits in the form beneath it. Do not click an email link.

This avoids redirects through browsers that cannot open them. Keep the Site URL set to the GitHub Pages website for any future link-based sign-ins. Always export a backup before pairing cloud sync.
