# A 45-minute class with ColdFreq

This is for colleges, clubs and CTF teams. Students send each other locked messages over a station everyone can hear, then work out what an eavesdropper would learn. Nobody needs an account or any background in cryptography.

**Read this first.** You can't read or moderate what students send, even on your own station. If your school requires that, use something else. ColdFreq is a prototype and isn't meant for anyone under 16.

## Before the class

- [Set up a station](../SELF-HOSTING.md#1-quick-start) with your class size as the answer to question 4. Up to five people can use coldfreq.com, but its limits are too low for a whole room on one connection.
- Try it on the classroom Wi-Fi, and send yourself a freq (that's a message, say *freek*).
- Students need a current browser each, and a way to share text, such as a class chat.

## The lesson

**0 to 5 min: listen.** Press **Tune in**. The voice is reading numbers that identify the broadcast, and the messages arrive as data. Press **1-click demo** to see one open.

**5 to 12 min: get a call sign.** Under **Your call sign**, press **Get a call sign**. It works right away, but it's gone if the tab closes, so type a passphrase of 12 characters or more and press **Set passphrase**. Press **Copy** and swap call signs with a neighbor. They're safe to share.

**12 to 25 min: send one.** In **Transmit**, paste your neighbor's call sign, write something harmless and press **Send a freq**. Leave the page open. When 30 people send at once, half the freqs arrive in about four minutes and the last takes six or seven.

While you wait, press **LAB** at the top, then **Inspect live 2,138 B packet**. Everyone in the room is looking at the same packets. Ask who each one is for.

**25 to 38 min: the two-person rule.** Work in threes. One person ticks **Two-person rule**, fills in the other two call signs and sends. Each of the others gets a sealed half. One presses **Copy Half** and shares it in the class chat, and the other pastes it in and presses **Combine & open**. Everyone saw that half go by, so ask why only one person could use it.

**38 to 45 min: talk, then clean up.** On a shared computer, press **Delete** under **Your call sign**, inside **Settings and recovery key**.

## Questions to ask

- **Who could tell that you got a message?** Nobody listening. Every browser downloads every packet, and only the right key opens one.
- **What does the station know?** Your internet address and when you sent something. It isn't told who the message was for.
- **Why are all the packets the same size?** So "ok" and a full page look alike. Some packets are filler, too.
- **How do you know who wrote to you?** You don't. The page says **Not proven** until you both save the same code word.
- **What would you attack?** The page itself. It comes from the station, so whoever runs that could change the code.

## After the class

Messages are erased 24 hours after they air, as long as the station is running. Call signs stay on its list.

- **Keeping it for next time:** [back up the call sign list](../SELF-HOSTING.md#back-up-the-call-sign-list), and set the number of people back to 1 if you leave it open to the public.
- **Finished with it:** `docker compose down -v` in the station's folder erases the messages, the call signs and the roster for good.
