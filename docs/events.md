# Set up and run an event

Do these in order, because rooms need a ticket to exist first. All of it is in the **Admin** menu
at the top.

1. **Event details.** Open **Event Management** and click **Edit** next to "First Gathering".
   Set its name, dates and address.
2. **A ticket to sell.** Click **Store Manager**, then **Add Item**.
   - Leave **Sold at** on your event, and **Includes a seat** on Yes. Each one sold then becomes a ticket
     for a seat.
   - Set **Visible** to Yes when it is ready. It is only in the store between **Sales start** and **Sales end**.
   - After saving, you can add **Special Prices** for buying several or for a limited time, and **Extras**.
3. **A room layout.** Click **Room Management**, then **Add Template**. Every 3 units is one square, so
   a height of 30 and a width of 60 gives 10 rows of 20. After saving, choose what a click does, such as
   **Adds a Seat**, and click squares to place seats. Each one saves as you go.
4. **The real room.** Click **Back to Rooms**, then **Add to Event** next to the template. Under
   **Rooms at This Event**, click **Edit** and choose the ticket people need to sit there. Without one,
   anyone who is logged in can sit in the room.
5. **News.** Add articles for the home page in **News Manager**.
6. **Helpers.** In **Event Management**, the event's **Admins** and **Staff** buttons choose who helps. They must have logged in once already.
7. **Rules and waiver.** If you want people to agree to rules before they buy a ticket, fill in the [Event Policy](#event-policy)
   before sales open.

Click **Done** to leave Room Management.

## Plan the next event early

Visitors always see the newest event that is **Visible**. To prepare another one without showing it:

1. In **Event Management**, add the event with **Visible** set to No.
2. Click **Work on This**. The rooms, store, news, sales and check-in pages now show that event, but only to
   you. Only super admins can do this.
3. When it is ready, edit it and set **Visible** to Yes. It replaces the old event straight away.

| Role | Can do |
|---|---|
| Staff | Approve and hide gallery pictures, approve schedule suggestions, check people in (including seeing the name buyers paid with), move people, reserve seats with a password, manage sponsors, edit the schedule, manage the caffeine log, run tournaments and approve suggested ones, add links to the "At the LAN" menu |
| Admin | Everything staff can, plus the store, news, PayPal sales, the User Manager with bans, and signing off on official tournaments |
| Super admin | Everything, for every event, including the event policy and waiver. The first one is made when you set up the site. Another one needs a command on the server: see the guide you installed it with |

Before you open sales, buy a ticket with a sandbox account, pick a seat and check yourself in.

## Schedule

**Schedule Manager**, in the menu under your name, is where you plan what happens at the event: tournaments, food, giveaways
and so on. Visitors see it on the **Schedule** page, by day, with what is happening now marked. That page
picks up changes within a minute, so it can stay open on a big screen. Clear **Show it to visitors** to keep an item to
staff for now. Times are shown in each visitor's own time zone.

Lines show where the event starts and ends. They come from the dates in **Event Management**, so there is nothing to add for them.
In Schedule Manager, items that start outside the event are also marked **Before the event** or **After the event**.

People with a ticket for the event can suggest an item on the Schedule page until it is over. Only they and staff see it
until staff click **Approve** in Schedule Manager, and the menu shows staff how many are waiting. Each person can have
five waiting at a time, and can take them back.

## Tournaments

In **Tournament Manager**, in the menu under your name, click **Add Tournament** and choose the format: single elimination (with
or without a third place match), double elimination, round robin or boiloff. For the other formats, see
[High scores](#high-scores) and [Screenshot contests](#screenshot-contests). Then:

1. **Sign-ups.** On the **Tournaments** page, a captain with a ticket signs up with just a team name. Others who are
   logged in can then join the team, even without a ticket. The captain can set a password for that.
   People without a team can click **I'm Looking for a Team**. Captains can then add them to their team right away, and
   they get a private message on Discord if they linked their account.
2. **Teams.** Staff see everyone with a ticket who isn't on a team yet. Drag people between teams, or use the menu next
   to their name, which also makes someone captain, or puts them on the list of people looking for a team.
3. **Check.** Click **Disable** on teams that can't take part. **Disable Incomplete Teams** does it for every team that
   is short of players, or has a captain without a ticket.
4. **Seeds.** In an elimination tournament, give the strongest teams a seed, with 1 for the best. Seeds 1 and 2 can't meet
   before the final of their bracket, and the best seeds get the byes. Choosing a seed that is taken moves the others down.
   Teams without a seed are drawn at random. Only whoever manages the tournament sees the seeds.
5. **Start Tournament** draws the teams that aren't seeded in a random order. Disabled teams are left out. From here teams can't be added
   or removed, but players can still be replaced.
6. **Scores.** Click a match to enter its score. The winners move on by themselves, and the public page keeps up.

With **Captains can report scores** checked, captains report the score of their own match on the tournament's page. It is off for
tournaments that staff add, on for ones people suggest, and can be changed at any time with **Edit**. Without it, only whoever
runs the tournament and staff enter scores. When both captains report the same score, it counts
right away, and staff see **Captains agreed** on the match. Until then, staff see it under **Reported by Captains**, where
they can accept a score or enter another one. The list in Tournament Manager shows how many scores there are to check. In
a boiloff, each captain reports their own score. It is filled in for staff, and counts once they save it.

In a **boiloff**, everyone plays at once. After each round, enter the scores and check who goes through, or let the site
check the highest scores. The rest are out. When only one goes through, it has won. **Undo Last Round** goes back a step.
Teams are ranked by the rounds they survived, then by their total score.

### High scores

These have no matches. Everyone plays for themselves, and their best try counts. With the same score, whoever had it first is ahead.

- **High score at a station:** people take turns at a game you set up. On the tournament's **Manage** page, which also works on a
  phone, find the player, type the score and save it. Someone with a ticket who hasn't signed up yet is signed up with their first score.
  Visitors who run their own tournament can only choose people who signed up themselves.
- **High score on your own PC:** players send in their score with a screenshot on the tournament's page. It counts once you approve
  it under **Scores to Check**, where you can also correct the number or reject it with a reason. A rejected one doesn't use up a try.

When you add one, choose how many tries everyone has, whether it is points or time, whether the lowest wins, and until when scores are
taken. People can sign up while it is going on. Nobody can enter or check their own score, not even whoever runs it.
At the end, check what is waiting and click **Finish Tournament** to announce the winners. **Reopen** takes that back.

Everyone can see the screenshots of the top three. The others are only for the player, staff and whoever runs the tournament. They are kept in
`gallery/screenshots/`.

### Screenshot contests

For something like a Minecraft build contest. Players send in a screenshot, you approve it, and then people vote. Choose how
many entries each player can send in, and when voting opens and closes. Both happen by themselves.

- **Entries** are only visible to the player and whoever runs it until voting opens. After that, no new ones are taken. You can still approve
  the ones that are waiting until voting closes. Entries from staff and admins are approved right away, and another staff member can still reject them. Rejecting an entry that people voted for gives them those votes back.
- **Who can vote:** choose between one vote for each ticket, one for each person with a ticket, or one for each person, even without a ticket. The last one
  brings new people to the site, because players can ask everyone they know to vote. They do need a Steam account to log in, and nothing stops
  someone from using several accounts. This can't change once someone has voted.
- **Votes:** with one vote for each ticket, someone with several tickets can give all their votes to one entry or divide them, but not to their own.
  They can change them until voting closes. Nobody sees the counts before that, not even staff.
- **Tickets that change hands:** when a ticket is given to someone else or refunded, its vote is taken back, and the new owner can vote with it.
  With one vote for each person with a ticket, the vote goes once they have no ticket left.
  Once voting has closed, the result stays as it is.
- **Ties:** let the players play rock paper scissors and record who won under **Ties** on the **Manage** page. That works for ties in the top
  three, one winner at a time, and can be undone. Nobody can record a tie they are in. If you don't, they share the place.

Click **Finish Tournament** to announce the winners. If someone has several entries, only their best one gets a place.

### Corrections and suggestions

A wrong score can be corrected, as long as the next match hasn't been played by the wrong team. **Stop and Delete Scores**
deletes all scores and starts over.

**Suggested tournaments.** People with a ticket can suggest a tournament on the Tournaments page. Staff see it in the menu
and in Tournament Manager, and **Approve** or **Decline** it. After that, whoever suggested it runs it: they get the same
page as staff for that one tournament, but only see people who signed up. Staff can still change everything.

It says everywhere that these are unofficial. Staff can click **Ask to Make Official**, and an admin then has to click
**Sign Off as Official**. The same person keeps running it.

Tournaments show on the Schedule page by themselves, at their start time, unless they are hidden.
The **At the LAN** menu only has Tournaments when there is one to show. Otherwise people with
a ticket see **Suggest a Tournament** there.

Tournaments stay on the site after their event, as long as the event isn't deleted. Once the next event is live, those that
were started are on **Past Tournaments**, by event with who won, and each keeps its page with the teams, bracket and scores.
Nobody can change them there. The link is at the bottom of the Tournaments page, or in the **At the LAN** menu while the new
event has no tournaments.

People find the tournaments they played in, with how they did, on their profile page. What they logged in the caffeine
log at each event and what they bought is there too. Everything from events that are over is below the rest, in sections of
its own. Only they can see their profile. On the seating chart, clicking someone shows their tournaments and caffeine at
this event.

## Popular games

**Popular Games**, in the **At the LAN** menu for staff and people with a ticket, shows how many ticket holders own each Steam
game, and how many played it in the last two weeks. It helps to choose tournaments and what to play. It only shows totals, never
who owns what. Only staff see games that one person owns, adult games, and games that aren't in the Steam store any more.

The site asks Steam for someone's games when they log in, at most once a day. Admins can click **Update from Steam** to do it for everyone with a
ticket whose list is missing or older than a day. Steam only shares the list of people whose **Game details** are public,
so the page also says how many keep theirs private. No hours are saved, and the list of someone who makes it private is
deleted at the next update.

Filter the list by single-player, multiplayer, co-op, PvP, LAN, shared screen or MMO. With several chosen, games need all of them.
This comes from the Steam store, which doesn't label every game fully: Counter-Strike 2 is only multiplayer there, not PvP.
Each game is checked again after 30 days. The lists use the same Steam API key as logging in.

It can also be filtered by release date, such as the past 5 years. The dates come from the Steam store too. For older
games that is when they first came out, and for games that were in early access it is usually the full release. Games without
a date only show with **Released Any Time**.

## Caffeine log

People with a ticket can log what they drink while the event is on, and see who has had the most. It is in
the **At the LAN** menu, and on the home page during the event. It warns people from 400 mg in 24 hours, which is what most
adults should have at most. Staff can already add drinks before the event, to try it out.

In **Caffeine Manager**, staff change the list of drinks, and click **Reset** to clear the log of someone who is
making things up, which also clears that event from their profile. The site comes with about 190 drinks, including
discontinued ones for old times' sake. After an update that has more drinks, those are added once, so ones you deleted stay gone. Their amounts are estimates, so check the ones you sell.

## Links in the "At the LAN" menu

In **At the LAN Links**, in the menu under your name, staff can add links to other websites for the event. Set **Show from**
and **Until** to have a link appear and disappear by itself, or click **Only During the Event** to fill in the event's own
times. Other websites open in a new tab. Click **Pick an Icon** to choose the icon in front of the link; without one it gets a
standard icon. The icons come from Font Awesome.

## Photo gallery

People who had a ticket or a seat, and staff, can add pictures at the bottom of **Gallery**, in the **At the LAN** menu, once the
event has started. Everyone can look. Pictures from staff show right away. Others wait until staff approve them, and the menu shows staff how
many are waiting. Staff can also hide an approved picture without deleting it, and show it again later. Staff can delete any
picture, and people can delete their own.

## Computers

This is optional and just for fun. People can keep their computers on their profile page, with specs, pictures and a story, also ones they no longer have. Under **Coming Up** they
choose what they bring to an event. Once it is over, a copy stays with the event under **Past Events**, so later upgrades don't change it.
They can also add a computer to an event that is already over.

Each computer is private until its owner checks **Let others see this computer**. People who are logged in then see it by clicking its owner on the
seating chart. There, staff can also hide a computer or a single picture, and show it again. Pictures don't need approval.

The pictures are kept in `gallery/computers/`.

## Big screen

**Big Screen**, in the menu under your name, is a page for a projector or TV at the event. It goes through the countdown, the
schedule, the tournaments with their brackets, standings, high scores with screenshots, and winners, the sponsors that said yes, and pictures from the gallery. It picks up changes within a minute, and
it only shows what visitors can see, so the computer behind it doesn't have to be logged in: just open `/screen` on it.

Move the mouse to see the settings. Press F for full screen, Space to pause, and the right arrow for the next slide. Choose there what this
screen shows. That is kept in the page's address, so with several screens each can have its own, such as
`/screen?show=tournaments` for one and `/screen?show=schedule,photos` for another.

Pictures come from this event first, and from earlier ones until there are 80. Very small pictures and long strips are left out. To
take one off the screen, hide it in the gallery. Over HTTPS, the page also keeps the display from going to sleep.

## Event policy

In **Event Policy**, in the **Admin** menu, super admins write the rules and waiver for the event. A new site starts with a
draft that has to be filled in, and a new event with the text of the last one. Nothing shows until you save it. Have a lawyer check
it before you rely on it as a waiver.

- **Buyers** have to check a box before they can pay for a ticket. Other items don't need it.
- **Others with a ticket,** such as someone who was given one or bought theirs earlier, see a reminder on every page until they agree.
- **People under 18** need the paper waiver, filled out and signed by a legal guardian. Everyone says whether they will be 18 at
  the event when they agree. The policy page, cart, receipt and profile link to the waiver.
- **Check-In** shows who is under 18, and only lets you check them in once you have it. Click **Take Photo of Waiver**, which opens
  the camera on a phone, or **Received, No Photo**. **Is 18 or Older**
  is for someone who chose the wrong answer. It also shows who hasn't agreed at all, with what to ask them. Click
  **Agreed, 18 or Older** if they agree out loud, **Under 18** if they need the waiver, or **Signed the Waiver** if they sign it
  on paper. You can still check them in without an answer.
- **Agreeing out loud** is saved with the time, the version and the staff member who asked. Only super admins can see that later, under
  **Who Agreed** in Event Policy. A wrong click can be undone right away.

Super admins can replace the waiver on the **Waiver** page, in the **Admin** menu. It is the same for every event, and only
asked for when the event has a policy. A new PDF is used right away. Earlier ones stay in the list, so you can go back to
one or delete it. Visitors can only open the one in use. A new site has none: upload one before you publish a policy, because
people under 18 can't be checked in without it. Have a lawyer in your state write or check it.

The **Waiver** page also lists whose signed waiver was received at the event, by whom, and the photos. Staff can add photos at Check-In, but
only super admins can open or delete them. A photo added to the wrong person has to be deleted there too, because **Undo** at Check-In
keeps it. The photos show names, addresses and signatures of families, so decide how long you need them and delete them after that.
Backups have them too.

Each change is kept as a new version, and the page lists who agreed to which version and when. Check **Everyone has to agree
again** for real changes. Otherwise earlier agreements still count.

## Personal information

At the bottom of their profile, people can download everything the site knows about them: a zip with a page to read, the same as `data.json`
for other programs, and their own pictures and photos of their signed waiver. It is never about anyone else, so names of teammates and staff aren't in it. Nobody has to approve
it, because they are logged in with Steam. Super admins see who did this under **Data Requests**, in the **Admin** menu.

They can also ask to delete it. A super admin has to approve that in **Data Requests** within 30 days, and a number next to **Admin** shows how many people are waiting.
The page there shows what goes and what stays before you decide. You can also refuse, with a reason that they see on their profile.

- **First to settle:** a ticket, sign-up or suggested tournament for an event that isn't over, and a refund that PayPal is still busy with.
- **Deleted:** their name, ID and picture from Steam, Discord link, roles, games, caffeine log, computers, gallery pictures and screenshots.
- **Kept without their name:** past tickets, seats, tournament results and votes. Orders keep the date, items, amount and PayPal order number.
- **Kept with their name,** only for super admins: signed waivers and the policies they agreed to. Bans keep the Steam ID and reason.
- **Not touched:** messages and roles in your Discord server, and what you have on paper.

This can't be undone. Backups can still have the information, so the site also keeps a list in `backups/deletions.json`, with account numbers and dates but no names.
Each time the site starts, such as after a restore, it deletes anyone on that list again. If you restore an old backup on another server, copy that file there first.

Someone who is banned can't log in to do any of this. The **Privacy** page, at the bottom of every page, says who to contact.

**Automatic cleanup.** One year after an event, the site removes the postal and internet addresses from its orders. The names, email, items and amounts stay.
It can also delete waivers and agreements to the policy: 3 years after the event for adults. The site doesn't know birthdays, so for minors it counts from
the youngest age you allow until they are 21, which is 8 years if that age is 13. This part is off until you turn it on. Ask a lawyer how long you need waivers first.

Super admins can change all of this in **Settings**, and the Privacy page changes with it. Nothing goes without 30 days of notice in **Data Requests**, where you can put
an event on hold. After you lift that, the 30 days start again.

## Refund an order

In **Sales**, click **Refund** next to the order. You can refund all of it or a part, and choose which
tickets to cancel. Cancelled tickets free their seats and go back on sale. For anything else that comes back,
such as shirts, change **Left** in the store yourself. PayPal usually keeps its fee.

## Track sponsors

**Sponsorship Manager**, in the menu under your name, lists the companies to ask. Each event starts fresh with
everyone as Not Contacted, but earlier answers and notes stay in view. Filter by **Said yes before** to
find the best ones to start with, and **Needs Follow-Up** for those with nothing new in 14 days. Companies
marked **Said Yes** are shown on the Our Sponsors page, so add
their banner. Without one, their name is shown on a default banner. That page and the home page show them in a new random order on each visit.

A company that said yes can also sponsor a tournament. In **Tournament Manager**, choose it under **Sponsored by** when you add or
edit the tournament. Its banner is then on the tournament's page, with a link to its website, and its name is in the lists, on the
big screen, on the Discord card and in suggested announcements. If the company is no longer marked **Said Yes**, it is hidden everywhere, and it
comes back when you mark it again.
