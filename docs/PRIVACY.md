# Voltage Player Privacy Policy

Last updated: 22 December 2026

This policy explains what personal data Voltage Player and the Voltage account service handle, why, who else receives it, and the rights you have over it. "Voltage", "we" and "us" mean the volunteer project that makes Voltage Player. Our contact details are in section 13.

Voltage has no ads, no analytics, no tracking and no crash reporting, and we never sell or rent your data.

## 1. Who is responsible

Voltage is the controller of the data stored on the Voltage account server (section 3). Data that your device sends directly to other services (section 5) is handled by those services under their own privacy policies, and Voltage is not responsible for it.

## 2. Using the app without an account

You can use Voltage Player without an account. In that case nothing is sent to Voltage's server. Your liked songs, playlists, recent plays, Wave and appearance settings, and the folders you choose stay on your device.

## 3. What the account service stores

If you create an account, the Voltage server stores:

| Data | Why |
|---|---|
| Username | To identify your account and let friends find you |
| Email address | To identify your account and to contact you about it. It is never shown to other users |
| Password, as an Argon2 hash | To sign you in. We never store or see your actual password |
| Display name, bio, accent colour, profile picture and banner | To show your profile. All optional except the display name |
| Friends, and friend requests you send or receive | To run the friends feature |
| What you're playing now (the song's ID, title, artist, cover image link, position and whether it's paused) | To show your friends, and to let them listen along. It is cleared when you stop playing, and hidden after 15 minutes without an update |
| Your library: liked songs, playlists, recent plays, and which of these you removed, with when each changed | To keep them the same on every device you sign in on. From version 0.4.6, songs from your own files are left out and stay on your device. Earlier versions included them with their file path, which is removed the next time a newer version syncs |
| Sign-in sessions, stored only as a hash, with when each was created and last used | To keep you signed in. Sessions unused for 90 days stop working |
| When your account was created | To run the service |

On your device, your sign-in token is kept in your operating system's credential store (on Windows, Credential Manager), not in a plain file.

## 4. Technical data

When the app talks to the Voltage server, the server sees your IP address. We use it only in memory to limit how many requests one address can make, to protect against abuse, and we do not save it to our database. The server's system logs record events such as a new account's username. The logs are kept on the server for a limited time and used only to run and secure the service.

Our hosting provider (section 6) may also process your IP address to deliver network traffic.

## 5. What your device sends directly to other services

To play music and show lyrics, the Voltage Player app on your device connects **directly** to other services. They receive your IP address and the details of each request, and they handle this data under their own privacy policies, not this one:

- **YouTube and YouTube Music (Google):** searches, the songs, albums and artists you open and play, and requests for audio and cover images. See Google's privacy policy at https://policies.google.com/privacy.
- **SoundCloud:** when you play a SoundCloud link, SoundCloud's official embedded player loads in the app and SoundCloud receives that request. See https://soundcloud.com/pages/privacy.
- **LRCLIB:** the title, artist and length of a song, to look up synced lyrics. See https://lrclib.net.
- **GitHub (Microsoft):** a check for new versions of Voltage Player, and the download if you install an update. See https://docs.github.com/site-policy/privacy-policies.

Voltage does not control these services and is not responsible for how they collect or use your data.

## 6. Who we share data with

- **Other users.** Anyone who knows your username can see your display name, bio, accent colour, profile picture and banner. Only your accepted friends see what you're playing now. Your email address is never shown.
- **Our hosting provider.** The account server runs on Amazon Web Services (AWS), in its Stockholm, Sweden region (EU). AWS stores and processes the data for us under its own data processing terms.
- **When the law requires it.** We may disclose data if we have to by law, or to protect the rights, safety or property of Voltage, our users or others.
- **If the project changes hands.** If someone else takes over running Voltage, your data may pass to them under this policy.

We share nothing else.

## 7. Legal bases (UK and EU)

Under the UK GDPR and the EU GDPR, we rely on:

- **contract:** to run your account and the features you sign up for;
- **legitimate interests:** to keep the service secure, prevent abuse and fix problems;
- **consent:** for optional profile details you choose to add. You can remove them at any time;
- **legal obligation:** where we must keep or disclose data by law.

## 8. International transfers

Our server is in the EU. If you use Voltage from outside the EU, your data travels to the EU to reach it. The third-party services in section 5 may process data in other countries, including the United States, under their own safeguards.

## 9. How long we keep data

- Account, profile and library data: until you delete your account.
- Sign-in sessions: until you sign out, or 90 days after they were last used.
- Now playing: cleared when you stop playing, and hidden after 15 minutes without an update.
- Friend connections: until either person removes them, or an account is deleted.
- Server logs: for a limited time, then overwritten.
- Backups, if any, are overwritten as they expire.

When you ask us to delete your account, we delete your account data from the live server within 30 days.

## 10. Your rights

Wherever you live, you can ask us to:

- tell you what personal data we hold about you and give you a copy;
- correct data that is wrong (you can also edit your profile in the app);
- delete your account and data;
- stop or limit how we use your data, or object to it;
- give you your data in a portable format.

Depending on where you live, the law gives you further rights:

- **UK and EU (UK GDPR, EU GDPR):** the rights above, plus the right to complain to your data protection authority. In the UK that is the Information Commissioner's Office (ico.org.uk).
- **United States (including California's CCPA/CPRA and similar state laws):** the right to know, delete and correct, and the right not to be treated differently for using these rights. We do not sell or share personal information for cross-context behavioural advertising.
- **Canada (PIPEDA), Brazil (LGPD), Japan (APPI), Singapore (PDPA), India (DPDP Act) and other countries:** the access, correction and deletion rights your local law gives.

To use any of these rights, email the address in section 13 from the email address on your account. We may need to confirm your identity first. We will reply within one month, or sooner where your law requires it.

## 11. Security

We protect your data with HTTPS for all traffic to our server, Argon2 password hashing, hashed session tokens and rate limits. No system is fully secure, so we cannot guarantee that your data will never be accessed without permission. If a breach puts your rights at risk, we will tell you and the relevant authorities as the law requires.

## 12. Children

Voltage is not for children under 13, or under the minimum age for online services where they live. We do not knowingly collect data from them. If you believe a child has created an account, email us and we will delete it.

## 13. Contact

Privacy questions and requests: **conner@connerst.dev**

## 14. Changes to this policy

We may update this policy. The date at the top shows the latest version. If a change significantly affects how we use your data, we will announce it in the app or on the project's GitHub page before it applies.

See also the [Terms of Service](TERMS.md).
