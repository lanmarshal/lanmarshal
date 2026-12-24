![LAN Marshal, the website for your LAN party](docs/images/banner.png)

# LAN Marshal

The website for your LAN party. People log in with Steam, buy tickets, pick their seats and sign up for tournaments. Your staff check people in, and your
Discord server joins in.

![The home page of an event, with a countdown](docs/images/home.png)

- **Tickets** with PayPal or at the door, with extras, special prices and refunds
- **Seating charts** that you draw, where people pick their own seat
- **Check-in** on a phone or laptop, with waivers for anyone under 18
- **Tournaments:** brackets, high scores and screenshot contests, with voice channels in Discord
- **A big screen** for the projector, a schedule, a photo gallery, sponsors and a caffeine log
- **Your name, logo and color,** and switches for the parts you don't need

| Pick a seat | Check people in |
|---|---|
| ![A seating chart with people in it](docs/images/seating.png) | ![The list of tickets to check in](docs/images/checkin.png) |

[Everything it can do](FEATURES.md), from visitors to super admins.

## Get started

**[Install it with Docker](docs/install.md)** on a server, in about half an hour. Or [on Unraid](docs/unraid.md), or [without Docker](docs/linux.md).

To just look around on your own computer:

```sh
docker run --rm --init -p 8085:8085 ghcr.io/lanmarshal/lanmarshal
```

Then open <http://localhost:8085>, and enter the setup code from the terminal. You need a [Steam key](docs/accounts.md#steam-required) to log in.

## Guides

- [Make the site yours](docs/settings.md): name, colors and switches
- [Accounts and keys](docs/accounts.md): Steam, PayPal and Discord
- [Set up and run an event](docs/events.md): tickets, rooms, schedule, tournaments and more
- [Look after the site](docs/maintenance.md): backups, bans, updates and problems
- [Work on the code](docs/develop.md)

It is made for groups in the United States: prices are in US dollars, and dates and the policies are written for there.

## Help

This is a hobby project, without any promises. If something doesn't work or is unclear, open an
[issue](https://github.com/lanmarshal/lanmarshal/issues). Leave out keys, and the names and addresses of people.

**Found a security problem?** Please don't put it in an issue. Use **Report a vulnerability** on the
[Security page](https://github.com/lanmarshal/lanmarshal/security).

## How this was made

LAN Marshal started in 2024 as the website of one LAN party group. Since December 2026, most of the code, tests, guides and artwork have been
written with Claude, an AI model by Anthropic, directed by the group's organizer. The voice in the closing sound is computer-generated too.

There are automated tests, but no independent security review. Try it with test payments before you sell real tickets, and please report what
you find.

## License

LAN Marshal is free software under the [GNU Affero General Public License](LICENSE), version 3 or later. You can use, change and share it. If you
change it and let people use your version over the internet, you have to offer them its source code: put it online, and enter the address
under **Source Code** in **Settings**.

It comes without any warranty. The names of the icons in `icons.json` are from [Font Awesome Free](https://fontawesome.com/license/free).
