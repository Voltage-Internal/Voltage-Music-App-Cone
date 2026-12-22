# Security

## Supported versions

Only the latest release gets security fixes. Voltage Player updates itself, so keep it up to date.

## Reporting a problem

If you find a security problem in Voltage Player or its account server, please report it
privately: open the repository's **Security** tab and choose **Report a vulnerability**.

Please don't open a public issue, post it anywhere else, or test it against other people's
accounts. Include what you found and how to reproduce it.

## What we do

- We look at every report and reply once we've checked it.
- Fixes ship in a normal update. Release notes list them as "Security and stability
  improvements" and don't describe the problem.
- We don't publish details of a report.

## How Voltage Player protects you

- Updates are only downloaded from this project's GitHub releases and are checked before
  they install.
- Passwords are never stored in readable form.
- The account server limits repeated attempts and rejects bad requests.
- Release builds connect to the official account server over HTTPS.
