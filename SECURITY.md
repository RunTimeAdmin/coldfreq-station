# Security

ColdFreq is a prototype and hasn't had an outside security review.

## Report a problem

Please report it privately, through **Report a vulnerability** on this repository's Security tab. Say what you did, what happened and what you expected. There's no reward program.

Test against your own copy (`npm start` is enough). Don't test against other people on a public station, and don't flood one.

## Already known

These are limits of the design, written up in [how it works](docs/how-it-works.md#what-can-still-leak):

- Whoever controls the server can send altered code to visitors of the website. The [extension](docs/extension.md) avoids most of this.
- The station sees internet addresses and the times of sends. It knows which slots were filler.
- There's no forward secrecy. A stolen recovery key opens every packet someone saved for that call sign.
- A large enough flood from many networks at once can fill the queue.
- The daily lock and weekly exercise are games. Scripts can solve them.

A way to do more than that is worth reporting: reading a message, telling who one is for, passing off a different key for a call sign, forging a code-word proof, or getting past the limits from a few addresses.
