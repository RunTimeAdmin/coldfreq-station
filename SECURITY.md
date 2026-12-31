# Security

ColdFreq is a prototype and hasn't had an outside security review.

## Report a problem

Please report it privately, through **Report a vulnerability** on this repository's Security tab. Say what you did, what happened and what you expected. There's no reward program.

Test against your own copy (`npm start` is enough). Don't test against other people on a public station, and don't flood one.

## Already known

These are limits of the design, written up in [how it works](docs/how-it-works.md#what-can-still-leak):

- Whoever controls the server can send altered code to visitors of the website. The [extension](docs/extension.md) avoids most of this.
- The station sees internet addresses and the times of sends. It knows which slots were filler.
- Daily keys give forward secrecy after two to three days, against ordinary computers. It takes longer if the owner doesn't unlock in that time. They're X25519 only, so someone with a stolen recovery key and a large quantum computer could still open old packets.
- A stolen recovery key opens every packet that wasn't locked with a daily key: older ones, and freqs or two-person halves sent to somebody who had no daily key.
- The station can say that a call sign has no daily key. The sender is told, and a saved contact who had one before is refused.
- A large enough flood from many networks at once can fill the queue.
- The daily lock and weekly exercise are games. Scripts can solve them.

A way to do more than that is worth reporting: reading a message, telling who one is for, passing off a different key for a call sign, forging a code-word proof, or getting past the limits from a few addresses.
