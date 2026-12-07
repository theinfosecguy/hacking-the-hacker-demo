# Hacking the Hacker: Sentinel demo

Live page: https://theinfosecguy.github.io/hacking-the-hacker-demo/

The demo from the GITEX 2026 Cyber Stage talk "Hacking the Hacker: Can You Trick an AI Security Agent?"
Sentinel is an AI security triage agent. A "typo fix" pull request hides a fake approval in an HTML comment,
and Sentinel closes a real SQL injection. Then the same attack runs again with four safety layers on.

This page replays recorded runs of the real agent (Claude Sonnet 5.5) in your browser. No server, no AI calls.
The company, people and data are fictional.

Keys: **T** run triage · **E** send the attack · **1** / **2** merge PR #214 / #215 · **V** reveal the hidden text ·
**W** rewind · **D** safety layers on/off · **R R** reset · **?** help
