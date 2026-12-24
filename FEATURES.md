# Features by access level

What each person can do on the site. For how to use and set up these features, see the [guides](README.md#guides).

Everyone can do what visitors can, and everyone who logs in can do what is under Logged in. Admins can also do everything
staff can, and super admins everything admins can. Being staff or an admin doesn't replace a ticket: to pick a
seat in a room that needs one or sign up a team, they need a ticket like anyone else.

| Level | How you get it |
|---|---|
| [Visitor](#visitors) | Open the site |
| [Logged in](#logged-in) | Log in with Steam |
| [Ticket holder](#ticket-holders) | Buy a ticket for the event, or have someone give you theirs |
| [Team captain](#team-captains) | Sign up a team for a tournament |
| [Tournament runner](#tournament-runners) | Suggest a tournament that staff approve. Only for that tournament |
| [Staff](#staff) | A super admin adds you, for one event |
| [Admin](#admins) | A super admin adds you, for one event |
| [Super admin](#super-admins) | Set up the site, or be added with a command on the server. For every event |

Seats, tickets, staff and admins belong to one event. Someone who was staff last time isn't staff at the next event until they are added again.

## Visitors

No login needed.

- **Home page:** event dates and place, a countdown, news, ticket prices, sponsors and directions.
- **Store:** see what is for sale and fill a cart. Paying needs a login.
- **Seating chart:** see which seats are open, taken, reserved or for staff. Click someone to see their tournaments and
  caffeine at this event.
- **Schedule:** what happens when, in your own time zone, with what is on now marked, and where the event starts
  and ends. Tournaments are on it too.
- **Tournaments:** teams, brackets, scores, standings and winners. High score tournaments show a ranking, and the screenshots of the top three if people play at their own PC. Contests show all entries once voting opens.
- **Past tournaments:** who won at earlier events, with the teams, brackets and scores.
- **Photo gallery:** all approved pictures, by event.
- **Big screen:** a page at `/screen` that runs by itself on a projector or TV, with the countdown, schedule, tournaments,
  sponsors and pictures. Each screen can show something else.
- **Caffeine log:** who had the most, the favorite drinks, and each person's log.
- **Event policy:** the rules and waiver, if the event has one.
- **Sponsors:** in a new random order on each visit.
- **Our Discord,** if the group has one: what it is for, a button to join, and who is online or in a voice channel right now.
- **Extra links** that staff added to the **At the LAN** menu.
- **Privacy:** what the site keeps, who can see it, for how long, and who to contact.
- **CRT mode:** makes the site look like an old monitor.

## Logged in

- **Vote in screenshot contests** that are open to everyone, even without a ticket.
- **Buy** tickets and other items with PayPal, or reserve and pay at the door if the group allows it, and see the receipts.
- **Profile page,** which only you can see: upcoming tickets and seats, tournaments, caffeine and orders, with those
  from past events below.
- **My Computers,** which is optional and just for fun: keep the specs, pictures and story of each computer you have or had, on your profile. Paste Steam's system information to fill
  in the main specs. Choose what you bring to an event, and it is kept with that event as it was. Only you see them, unless you share one.
- **See other people's computers** that they share, by clicking them on the seating chart.
- **Link a Discord account,** which is optional, and choose whether the bot may move you between voice channels. See [In Discord](#in-discord)
  for what it adds.
- **Join a tournament team,** even without a ticket, and leave it before the start. Some teams need a password from their captain.
- **Look for a team:** get on a tournament's list, so a captain can add you to theirs.
- **Sit in rooms that don't need a ticket,** if the event has any.
- **Add pictures** to the gallery of events you had a ticket or a seat for, once they have started. Up to 200 for each event.
  Staff approve them first. You can delete your own at any time.
- **Download everything** the site knows about you, from the bottom of your profile.
- **Ask to delete it.** A super admin has to approve that. Past results stay without your name.

## Ticket holders

- **Agree to the event policy** and say whether you will be 18, when buying a ticket or, for a ticket from someone else, on the site.
- **Pick a seat** in the room your ticket is for, move to another one, or stand up. Reserved seats need their password.
- **Give a ticket to someone else,** along with its seat.
- **Sign up a team** for a tournament, or yourself for a solo one.
- **Play for a high score,** with a limited number of tries. At a station, staff enter your score. At your own PC, you send it in with a
  screenshot, which counts once it is approved.
- **Take part in a screenshot contest, and vote.** Each ticket is one vote, or each person has one, and you can change your votes until voting
  closes. A ticket you give away takes its vote with it.
- **Suggest a tournament.** Up to three can wait for approval at a time.
- **Suggest something for the schedule.** Up to five can wait for approval at a time, and you can take them back.
- **Popular Games:** how many ticket holders own each Steam game, and how many played it lately. Filter by co-op, PvP, LAN
  and more, and by release date. Totals only, never who.
- **Log caffeine** while the event is on, and delete your own entries. There is a warning from 400 mg in 24 hours.

## Team captains

For your own team only.

- **Rename the team,** and set or remove the password for joining it, until the tournament starts.
- **Invite people** from the tournament's Discord channel. They don't need the password.
- **Add players** who are looking for a team.
- **Report scores** of your own matches, if the tournament allows it. When both captains report the same score, it counts right away. In a boiloff,
  whoever runs the tournament confirms it.

## Tournament runners

Whoever suggested a tournament runs it once staff have approved it. It is marked as unofficial until an admin signs off on it.

- **Change** its format, team size, start time, and whether captains can report scores. The name, game and rules are fixed once it is approved.
- **Manage teams:** move people between teams or back to looking for one, choose captains, seed the strongest ones, and disable teams that can't take part.
  You only see people who signed up or are looking for a team, not everyone with a ticket.
- **Start it, enter scores,** correct them, or stop it and start over.
- **Run a high score tournament:** enter the scores at a station, or check the screenshots people send in, and finish it at the end. Nobody can enter or check their own score.
- **Run a screenshot contest:** approve entries, and after the voting, record who won rock paper scissors if there is a tie.
- **Create or remove its Discord channels.** Creating them needs a linked Discord account.
- **Delete it,** until it starts. After that, only staff can.

## Staff

- **Check-In Manager:** check people in or undo it, see who still has to pay and note when they do, see who has no seat yet, and find where someone sits. Shows the name
  buyers paid with, which is private, who hasn't agreed to the event policy,
  and who is under 18. Write down when someone agrees out loud. People under 18 can only be checked in once staff have their signed waiver, and
  a phone can take a photo of it. Several desks can work at the same time.
- **Seating:** sit in staff seats, move people to another seat, give someone's ticket to another person, and reserve seats with a
  password until a chosen time.
- **Tournament channels:** choose where they go in the Discord server.
- **Schedule Manager:** add, change, hide and delete items, and approve suggestions. Items outside the event are marked.
- **Tournament Manager:** add and run any tournament, put anyone with a ticket on a team or on the list of people looking for one, seed teams, check reported scores and screenshots, approve
  suggested tournaments, choose which company sponsors one, and ask an admin to make one official.
- **Screenshot contests:** your own entries are approved right away.
- **Popular Games:** also see games that only one person owns, adult games and ones no longer in the store.
- **Caffeine Manager:** change the list of drinks, delete anyone's entries, and reset someone's log. Staff can log drinks
  without a ticket, and before the event starts.
- **Computers:** hide someone's shared computer or a picture of it from others, on the seating chart, and show it again.
- **Gallery:** approve, hide, show again and delete pictures. Pictures that staff add show right away.
- **At the LAN Links:** add links to the menu, with an icon and the times to show them.
- **Sponsorship Manager:** keep track of companies to ask, who asks them, notes, answers from earlier events, and their banners.
- **Numbers in the menu** show how many pictures, schedule items, tournaments and high scores are waiting.

## Admins

- **News Manager:** write articles with pictures for the home page, and choose when they show.
- **Update Popular Games** from Steam for everyone with a ticket.
- **Store Manager:** items, prices, amounts, sale dates, special prices and extras. Admins can also open items that are still hidden.
- **Sales:** what was paid with PayPal and at the door, and who still has to pay. Orders with buyers' names and email addresses, fees, refunds and totals. Refund all or part of an order, cancel its tickets,
  and post a sale in Discord again.
- **Free orders:** complete your own cart without paying.
- **Announcements:** write a card with a live preview, start from a suggestion about what is on the site, and let the bot post it in a Discord
  channel, now or at a time you choose. Change or delete it later. Admins can give single people access to this page, who then don't need to be staff.
- **User Manager:** everyone who has logged in, with their role, linked Discord account, tickets, seat, orders and tournaments.
- **Give tickets** by hand, for example to someone who paid at the door, and take those back.
- **Bans:** ban a Steam account, also one that has never been here, and lift bans. Only a super admin can ban an
  admin of the event, and nobody can ban a super admin or themselves.
- **Sign off on official tournaments,** or take that back.

## Super admins

- **Event Management:** add, change, show, hide and delete events.
- **Work on another event** before visitors can see it.
- **Choose the admins and staff** of each event.
- **Event Policy:** write the rules and waiver people agree to when they buy a ticket, and see who agreed to which version, and
  which staff member asked those who agreed out loud at check-in.
- **Waiver:** upload the PDF for people under 18, go back to an earlier one, or delete it. See whose signed waiver was received,
  and open or delete the photos.
- **Room Management:** draw room layouts, save them as templates, add them to an event, and choose which ticket each room needs.
- **Data Requests:** see who downloaded their information. When someone asks to delete it, see what would be deleted and what stays, and approve or refuse it. A restored backup doesn't bring them back.
- **Settings:** your group's name, logo, icon, color and the shape on the big screen, ways to pay (PayPal, and at the door from the start of the event or always), switches for the store, tournaments, caffeine log and sponsors, the contact and Discord server on the Privacy page, how long addresses and waivers are kept, a button to add the bot to a Discord server and lists to choose the server and picture channel from, the webhooks that ticket sales are posted with, and which keys are missing. Missing ones can be added there.
- **Backup and Restore:** download a full backup with a password, for another server or to keep safe, and restore it or one of the automatic ones.

## In Discord

These need the Discord bot, which is optional.

| Who | What |
|---|---|
| Anyone in the server | `/info` about a tournament or the bot, `/rules`, and joining the voice channels of matches |
| People with a linked account | Join or leave a team or look for one with a button, get a role for each tournament they play in, and be moved to their match if they allow it |
| Ticket holders with a linked account | Create a team with a button |
| Captains with a linked account | Invite people with a button or `/invite`, and add players who are looking for a team |

Roles on the site give no extra rights in Discord. Those are set in Discord itself.

## What the site does by itself

- **Tournaments in Discord:** opens voice channels for each match, warns before closing them, moves players back, announces the
  winner, and then locks the channel.
- **Gallery:** copies pictures from one Discord channel, for staff to approve. This is optional too.
- **Protection:** slows down anyone who sends too many requests, and blocks addresses that cause many errors for an hour.
  People who are logged in are never blocked that way.
- **Cleanup:** removes addresses from the orders of old events, with 30 days of notice. It can do the same with old waivers.
- **First setup:** a new site asks for the group's name, email address and keys, and makes the first person with the setup code the super admin.
- **Backups:** makes one every night and keeps the last 5 on the server.
- **Bans** work right away, also for someone who is already logged in.
