# Roadmap

What's being worked on for ColdFreq, in rough order. There are no dates, and the order can change.

## In progress

- **The browser extension in the Chrome Web Store.** It carries its own copy of the app, so a changed page on the server can't reach you. For now you can [build it yourself](docs/extension.md).

## Next: room for a crowd

A broadcast station gets busier with every listener, because everyone downloads everything.

- **Faster broadcasts.** Every open tab asks for the new slot at the same moment. The station will answer from memory instead of reading the database each time.
- **Faster sign-ups.** Save new call signs in groups, so a rush of them doesn't hold up the broadcast.
- **More airtime when it's busy.** Messages wait for a place in a slot, and a long queue means a long wait. More packets per slot would shorten it, but every listener downloads and checks each one, so the right number needs testing.
- **A warning about the wait.** Tell you before you send when the queue is long.
- **Lighter visits.** Let browsers keep the fonts and sounds instead of fetching them each time.

## Later

- **Firefox.** The extension is only tested in Chrome.
- **Phones.** Proper testing on real iPhones and Android phones.
- **A smaller call sign list.** Your browser downloads the whole list so the station never learns who you're writing to. That gets heavy as the list grows, and a lighter way has to keep the same secret.
- **Stations for classes and clubs.** Make a private one easier to set up than it is in [SELF-HOSTING.md](SELF-HOSTING.md).
- **New locks and exercises**, added in batches.

## What won't change

- No account, email address or phone number.
- Every packet is the same size, and filler looks the same as a message.
- Everyone gets every packet. The station doesn't deliver to anyone in particular.

Have an idea? Open an issue. For a security problem, use [SECURITY.md](SECURITY.md) instead.
