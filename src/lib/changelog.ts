/**
 * Product changelog for the in-app "What's new" modal (FR: catch users up on new
 * features/fixes when a version ships, SaaS-style). Keep it USER-FACING — describe
 * the value, not the implementation — and add an entry whenever you bump the app
 * version for something users would notice.
 *
 * ## Order is COMPUTED, not maintained — and that is the point
 *
 * `CHANGELOG` is `RELEASES` sorted newest-first at module load, so `CHANGELOG[0]`
 * is still the latest release. The literal below may be in ANY order.
 *
 * That freedom exists to kill a specific, recurring failure. Every release
 * inserts a new entry, and while this file required newest-first ordering, every
 * release inserted at the SAME first line — so two branches that each add an
 * entry always collide, and a branch that sits while several releases land
 * collides with all of them. On 2026-09-15 seven core releases shipped in a day
 * and `auto/COSMOS-158` became unrebaseable against every one of them; its change
 * had to be lifted onto a fresh branch by hand.
 *
 * Computed order was HALF of an attempted fix. The other half — marking this file
 * `merge=union` in `.gitattributes` so git kept both sides' added lines — was
 * tried on 2026-09-15 and REVERTED the next day: union aligns on lines two
 * inserted entries happen to share, so it spliced one entry's opening brace onto
 * another's closing brace and produced a file that did not parse, while exiting
 * 0. See `.gitattributes`, which now says NO driver and why.
 *
 * So this file still CONFLICTS on concurrent releases, deliberately. That is the
 * cheap failure: `src/lib/changelog.ts` is in VERSION_RACE_TRIO, so the rebase
 * resolver treats the conflict as mechanical and resolves it. Computed order
 * still earns its keep — an entry may be inserted ANYWHERE in the literal, so
 * resolving means keeping both sides rather than re-ordering them.
 */

export type ChangeKind = "feature" | "improvement" | "fix";

export interface ChangeEntry {
  kind: ChangeKind;
  text: string;
}

export interface Release {
  version: string; // "2.157.0"
  date: string; // ISO date, "2026-07-07"
  title: string; // short headline
  highlights: ChangeEntry[];
}

/** Release entries as authored, in whatever order the file happens to hold them.
 *  Never read this directly — `CHANGELOG` is the ordered view. */
const RELEASES: Release[] = [
  {
    version: "2.600.1",
    date: "2027-01-01",
    title: "Clearer approval requests",
    highlights: [
      {
        kind: "improvement",
        text: "When an app asks you to approve a change, a person's sign-in address now has its own line, so a misleading display name can't pass for someone else. Projects show their key, teams show their project, and Approve waits a moment again whenever the request changes.",
      },
      {
        kind: "improvement",
        text: "Cosmo's own confirmations about people now show the same: their sign-in address apart from their name, and a warning when someone else has the same name or it mixes alphabets. They also say which project a team or milestone is in. Where Cosmo offers a Confirm button, something it can't name to you can't be confirmed, by the button or by replying yes.",
      },
      {
        kind: "improvement",
        text: "Cosmo and connected apps no longer delete a private note for anyone but its author, administrators included, nor a comment that was hidden or is marked above what your organization may read. They now say why, and who to ask.",
      },
    ],
  },
  {
    version: "2.600.0",
    date: "2027-01-01",
    title: "AI apps can ask, and you decide",
    highlights: [
      {
        kind: "feature",
        text: "Apps you connect can now ask to delete things, change many work items at once, share notes and filters, and add or remove people on a project. They can only ask: you get a link to a page in Cosmos that shows exactly what would change, and nothing happens until you approve it there. To allow it, connect the app again and tick the new choices.",
      },
      {
        kind: "improvement",
        text: "An API key or connected app allowed to log time, but not to see time entries, no longer lists them for AI apps. To get the list back, connect again and allow \"See time entries\", or add time:read to a new key.",
      },
    ],
  },
  {
    version: "2.599.0",
    date: "2027-01-01",
    title: "AI apps can work with meetings, notes, documents and boards",
    highlights: [
      {
        kind: "feature",
        text: "If you allow it, apps you connect can now work with meetings, notes and documents, search them by meaning, look up people, and work with boards, sprint ceremonies, risks, blockers, deliverables, change requests and compliance controls. Approving, accepting, assessing and closing stay with people. Each is a separate choice when you connect, and an app still sees only what you can. Apps connected before this keep the access you gave them; connect again to add more.",
      },
      {
        kind: "fix",
        text: "An API key limited to some projects no longer reaches meetings that belong to no project.",
      },
      {
        kind: "improvement",
        text: "When something carries a classification marking anywhere in it, Cosmo and connected apps now leave out its title and text wherever it appears, and still show you the rest of the list.",
      },
      {
        kind: "improvement",
        text: "Editing a comment on a work item, risk or deliverable now records when it was edited, and Cosmo and connected apps can see it. Edits made before this release were not recorded.",
      },
      {
        kind: "fix",
        text: "The audit log no longer keeps the titles of notes, nor the first words of notes, meetings and ceremony notes written through Cosmo or a connected app. It records that they were written, and by whom.",
      },
      {
        kind: "fix",
        text: "A web address such as fedramp.gov is no longer mistaken for a classification marking.",
      },
    ],
  },
  {
    version: "2.598.1",
    date: "2027-01-01",
    title: "Connect Codex, Cursor, VS Code and Gemini CLI",
    highlights: [
      {
        kind: "improvement",
        text: "Settings \u2192 Connected Apps now has the exact steps for Claude Code, Codex, Cursor, VS Code and Gemini CLI, and for any other app that supports remote MCP servers. The same steps are in the developer guide.",
      },
      {
        kind: "fix",
        text: "The command for Claude Code connected Cosmos in one folder only. It now works in all your projects.",
      },
      {
        kind: "fix",
        text: "Cursor can now finish signing in when it asks to be opened through its own link.",
      },
    ],
  },
  {
    version: "2.598.0",
    date: "2027-01-01",
    title: "Work in Cosmos from Claude Code and other AI apps",
    highlights: [
      {
        kind: "feature",
        text: "Connect Claude Code, or any AI app that supports MCP, to Cosmos. It signs you in through your browser, acts as you, and can search, read, create and update work items, with only the access you choose. It can't delete anything, and every change it makes is in the audit log.",
      },
      {
        kind: "feature",
        text: "Settings has a new Connected Apps page. See and disconnect the apps you connected, and follow the steps to add one. Security admins decide whether apps may connect at all (it starts off), whether they may make changes, and which apps are allowed.",
      },
      {
        kind: "improvement",
        text: "API keys have two new scopes: one to create projects, and one to let an AI app use the key where nobody can sign in through a browser. A key limited to some projects can't create new ones.",
      },
      {
        kind: "fix",
        text: "The check that keeps marked text away from AI models missed a banner, such as CUI or FOUO, when it stood at the start of a line inside an item, note or comment. It now catches it there too.",
      },
    ],
  },
  {
    version: "2.597.0",
    date: "2027-01-01",
    title: "Bring a Linear team into Cosmos",
    highlights: [
      {
        kind: "feature",
        text: "Organization owners and admins can now import a Linear team into a project of its own. Issues keep their numbers, dates, authors, comments, sub-issues and links, and a private team becomes a members-only project. Run it again to bring over what changed since; anything edited in Cosmos is left alone, and no one is notified. The scripts and steps are in the repository under tools/linear-import.",
      },
    ],
  },
  {
    version: "2.596.0",
    date: "2027-01-01",
    title: "Groundwork for connecting AI apps",
    highlights: [
      {
        kind: "feature",
        text: "Cosmos can now approve outside apps with a proper sign-in page: you see who is asking, pick the organization, choose what the app may do and which projects it may use. Nothing can connect yet: it's off for every organization until the next release adds the switch in Settings.",
      },
    ],
  },
  {
    version: "2.595.5",
    date: "2026-12-30",
    title: "Easier-to-read charts, rows and inputs",
    highlights: [
      {
        kind: "fix",
        text: "Charts, highlighted rows, finished items, dark inputs, placeholders and the page background are easier to read.",
      },
    ],
  },
  {
    version: "2.595.4",
    date: "2026-12-29",
    title: "The side drawer leaves room for the page",
    highlights: [
      {
        kind: "fix",
        text: "On smaller screens the side drawer (Assistant, Chat, Meetings, Notes, Feedback) now narrows to leave room for the page, instead of squeezing the page or running off the window. Your chosen drawer width comes back when the window is wide enough.",
      },
    ],
  },
  {
    version: "2.595.3",
    date: "2026-12-29",
    title: "Status labels you can read",
    highlights: [
      {
        kind: "fix",
        text: "Program Management: status labels and pills are easier to read in every theme. Problem labels (Critical, High, Missed, Off track, Rejected, Overdue, Escalated, late and overdue day counts, missed KPI targets, open blockers and RAID Issues) now show in red, not amber or orange; vendor and procurement labels use a slightly different purple, and grey labels like Upcoming and Low are a little easier to read.",
      },
    ],
  },
  {
    version: "2.595.2",
    date: "2026-12-29",
    title: "Red and status text you can read",
    highlights: [
      {
        kind: "fix",
        text: "Error messages, overdue counts, delete links and other red text now use one darker red that is easy to read in every theme, light and dark. Before, some red text was too faint, most of all in light mode.",
      },
      {
        kind: "fix",
        text: "Program Management: status words in green and amber (On file, At risk, Medium, Under review, staffing pills, burn percentages) are now readable. Spend bars over 100% now show red, so they stand apart from the amber warning bars.",
      },
      {
        kind: "fix",
        text: "Grey labels on RAID board chips, the timeline's Enabler tag and the empty-board notice are easier to read.",
      },
    ],
  },
  {
    version: "2.595.1",
    date: "2026-12-29",
    title: "Sprint boards update after Manage",
    highlights: [
      {
        kind: "fix",
        text: "Sprint boards now update right away when you start, complete, rename or delete a sprint in Manage. Moved items show in their new sprint without a reload.",
      },
    ],
  },
  {
    version: "2.595.0",
    date: "2026-12-28",
    title: "A calmer sprint strip",
    highlights: [
      {
        kind: "improvement",
        text: "Team layout: the sprint strip starts with one button naming the sprint. Select it to pick another sprint, see all items, or manage sprints. The sprint goal is an icon you select to read it. The item count and \"days left\" are gone.",
      },
      {
        kind: "improvement",
        text: "Team layout: an active sprint shows \"Day 5 of 14\" and, when items have story points, \"12 of 30 pts\" for the whole sprint (or the picked team), counted the same way as the Portfolio card. Classic projects do not change.",
      },
    ],
  },
  {
    version: "2.594.0",
    date: "2026-12-28",
    title: "Plain sprint name in the filter bar",
    highlights: [
      {
        kind: "improvement",
        text: "Team layout, with the query language on: a board showing one sprint and nothing else now says \"Showing Sprint 12\" in its filter bar, instead of the raw query. Select Query to see the query itself. Classic projects do not change.",
      },
    ],
  },
  {
    version: "2.593.1",
    date: "2026-12-28",
    title: "Easier-to-read status colours on every skin",
    highlights: [
      {
        kind: "fix",
        text: "Status badges are easier to read on every skin, in light and dark mode, including on highlighted rows. Red error text is easier to read.",
      },
      {
        kind: "fix",
        text: "Atelier now stays fully light when your theme is set to System and your computer is in dark mode.",
      },
    ],
  },
  {
    version: "2.593.0",
    date: "2026-12-28",
    title: "Team layout boards use the whole window",
    highlights: [
      {
        kind: "improvement",
        text: "Team layout: boards now run to the bottom of the window. The room for the Claude button moved inside each board, so you can still scroll the last card or row clear of it. Classic projects and phones do not change.",
      },
    ],
  },
  {
    version: "2.592.5",
    date: "2026-12-28",
    title: "Long names in drop-down lists",
    highlights: [
      {
        kind: "fix",
        text: "Long names in drop-down lists now wrap onto more lines instead of being cut off. Hover a searchable picker to see its full value.",
      },
    ],
  },
  {
    version: "2.592.4",
    date: "2026-12-28",
    title: "Team picker tidy-up",
    highlights: [
      {
        kind: "improvement",
        text: "The team picker in the project header now shares its long-name style with the other team pickers. How it looks does not change.",
      },
    ],
  },
  {
    version: "2.592.3",
    date: "2026-12-28",
    title: "Long team names fit the ceremony board header",
    highlights: [
      {
        kind: "fix",
        text: "Ceremony boards: a long team name on a team's own board no longer runs past the header; hover it to see the full name.",
      },
    ],
  },
  {
    version: "2.592.2",
    date: "2026-12-24",
    title: "Security updates to the database and web-proxy images",
    highlights: [
      {
        kind: "fix",
        text: "Security updates to the database and web-proxy images. Nothing changes in how Cosmos works.",
      },
    ],
  },
  {
    version: "2.592.1",
    date: "2026-12-24",
    title: "Portfolio People and cards are clearer, and red text is readable in every theme",
    highlights: [
      {
        kind: "fix",
        text: "On Portfolio People, the \"over 100%\" count now matches the people shown after filters. With no one on the projects yet, it says so instead of \"No one here matches these filters\". The legend shows \"Other\" only when someone has an Other share.",
      },
      {
        kind: "fix",
        text: "Portfolio project cards no longer show \"Day 1\" before a sprint starts. Cancelled items no longer count toward a card's sprint progress or health.",
      },
      {
        kind: "fix",
        text: "Red warning text is now easy to read in dark mode and in every skin. This covers Portfolio, the staffing tracker's red pills and over-100% totals, and the vendor tracker's over-budget bar.",
      },
    ],
  },
  {
    version: "2.592.0",
    date: "2026-12-23",
    title: "A tidier Team layout project header",
    highlights: [
      {
        kind: "improvement",
        text: "Team layout: the project header works on any screen: the tabs scroll when space is short, and move to their own line under the project name on narrow screens. The breadcrumb names the tab you are on, the open board's actions sit in one \"⋯\" after the tabs, roadmap boards are under Roadmap & Goals, and the More menu lists only links (board actions are in Arrange More). The team lock and notes are one small icon you can click, tap or point at. Intervals, Import and Members are icons, and an empty tab says what it is for.",
      },
    ],
  },
  {
    version: "2.591.8",
    date: "2026-12-23",
    title: "Portfolio and staffing load faster",
    highlights: [
      {
        kind: "improvement",
        text: "Portfolio and the staffing screen now check which projects you can see in one step, so they stay fast as an org adds projects. What you see does not change.",
      },
    ],
  },
  {
    version: "2.591.7",
    date: "2026-12-23",
    title: "Long team names fit their pickers",
    highlights: [
      {
        kind: "fix",
        text: "Long team names no longer stretch or cut off team pickers. Point at a picker to see the full name, and team lists show long names in full. This covers item details, the create, save filter, subscribe and capacity dialogs, board and query filters, Portfolio, the program calendar, automations and plan items.",
      },
    ],
  },
  {
    version: "2.591.6",
    date: "2026-12-23",
    title: "A board named \"New\" opens from its tab",
    highlights: [
      {
        kind: "fix",
        text: "A board named \"New\" now opens from its tab. Before, its tab opened the new-board page instead.",
      },
    ],
  },
  {
    version: "2.591.5",
    date: "2026-12-23",
    title: "Blocked Work stays current on an open dashboard",
    highlights: [
      {
        kind: "fix",
        text: "Dashboard: Blocked Work ages now stay current while the page is left open.",
      },
    ],
  },
  {
    version: "2.591.4",
    date: "2026-12-23",
    title: "Plans save when someone adds the same new tags",
    highlights: [
      {
        kind: "fix",
        text: "Creating many items from a plan no longer fails with a server error when someone else adds the same new tags at the same moment.",
      },
    ],
  },
  {
    version: "2.591.3",
    date: "2026-12-22",
    title: "Creating many items from a plan holds others up for less time",
    highlights: [
      {
        kind: "improvement",
        text: "Creating many items at once from a plan no longer holds up other people adding tickets to the same project for as long.",
      },
    ],
  },
  {
    version: "2.591.2",
    date: "2026-12-22",
    title: "Steadier sprint numbers",
    highlights: [
      {
        kind: "fix",
        text: "Archiving a work item now records the server's time, so a computer clock that is off no longer moves it to the wrong side of a sprint's close. Completing a sprint now counts work restored a moment before.",
      },
      {
        kind: "fix",
        text: "The assistant's work-item lists now leave out archived items, as the board does. Ask it to include archived items to see them.",
      },
    ],
  },
  {
    version: "2.591.1",
    date: "2026-12-22",
    title: "Long team names in the team picker",
    highlights: [
      {
        kind: "fix",
        text: "Team layout: point at the team picker to see a long team name in full, and the team list now wraps long names instead of cutting them off.",
      },
    ],
  },
  {
    version: "2.591.0",
    date: "2026-12-22",
    title: "Get COSMOS notifications by email",
    highlights: [
      {
        kind: "feature",
        text: "Get COSMOS notifications by email: an admin turns it on in Settings > Integrations, and each person chooses on their Profile to get an email when an item is assigned to them or they're mentioned. Emails come from your organization's own email sender, skip your quiet hours, and have an unsubscribe link.",
      },
    ],
  },
  {
    version: "2.590.1",
    date: "2026-12-21",
    title: "Quick clicks on Work Items and Feedback",
    highlights: [
      {
        kind: "fix",
        text: "Clicking to another page right after opening a work item or feedback link no longer sends you back.",
      },
    ],
  },
  {
    version: "2.590.0",
    date: "2026-12-21",
    title: "Program Management is now Portfolio",
    highlights: [
      {
        kind: "feature",
        text: "Program Management is now called Portfolio. Old links still work. A link with no view now opens the new Projects view; Overview and Calendar are one click away and work as before.",
      },
      {
        kind: "feature",
        text: "Portfolio: a new Projects view shows one card per project you can see, with its PI, the current sprint (day, items done, on track or behind), item counts, and how many people are on it and how many are over 100%.",
      },
      {
        kind: "feature",
        text: "Portfolio: a new People view shows each person's allocation as a bar split by project. Over 100% shows in red. Filter by project, team, name, or only people over 100%. Projects you can't see are added up as Other.",
      },
    ],
  },
  {
    version: "2.589.0",
    date: "2026-12-21",
    title: "Sign in with Microsoft for partner companies",
    highlights: [
      {
        kind: "feature",
        text: "Admin → Sign-in providers: list partner companies' Microsoft directories and their email domains. Invited people from those companies can then create their account with \"Sign in with Microsoft\", without being added as guests. Someone who already has an account connects Microsoft from Profile → Sign-in methods.",
      },
      {
        kind: "improvement",
        text: "Microsoft sign-in now says when you cancelled, or when your organization's IT must approve the app, instead of \"Sign-in expired\".",
      },
      {
        kind: "improvement",
        text: "Admin → Sign-in providers shows setup warnings, and refuses a save if someone else changed the settings since you opened the page.",
      },
    ],
  },
  {
    version: "2.588.1",
    date: "2026-12-21",
    title: "Long team names wrap on the Dashboard",
    highlights: [
      {
        kind: "fix",
        text: "Dashboard By team: a long team name now wraps inside its panel, the text below the panels and the list a panel opens, instead of running past the edge.",
      },
    ],
  },
  {
    version: "2.588.0",
    date: "2026-12-18",
    title: "See when someone is over 100% across projects",
    highlights: [
      {
        kind: "feature",
        text: "Staffing: a new Total column shows each person's allocation across all their projects. Over 100% shows in red, and a line at the top counts how many people are over. Open a person to see the split by project; projects you can't see are added up as Other.",
      },
      {
        kind: "feature",
        text: "Staffing: set a person's % for each team they are on in this project (share of their total time). You see a warning if the team split is more than their project %. It still saves.",
      },
      {
        kind: "improvement",
        text: "Members: when you add someone, you can set their Allocation %. You see their current total across projects, and what it would be, before you click Add.",
      },
    ],
  },
  {
    version: "2.587.5",
    date: "2026-12-18",
    title: "Sprint capacity uses your project's unit",
    highlights: [
      {
        kind: "fix",
        text: "The Plan capacity dialog now uses your project's unit: story points for software projects, hours for others. It used to always say hours, while Start Sprint and the Capacity panel read the same numbers as points in software projects. If you set capacity in hours in a software project, check it: it now shows as points.",
      },
      {
        kind: "fix",
        text: "For API users: sprint capacity is a number in the project's unit. `GET /api/v1/orgs/{orgId}/projects/{projectId}/intervals/{intervalId}/planning` returns it as `unit` (`points` or `hours`).",
      },
    ],
  },
  {
    version: "2.587.4",
    date: "2026-12-18",
    title: "Note-taker stays in its channel's project",
    highlights: [
      {
        kind: "fix",
        text: "In a channel linked to a project, the Note-taker now reads and creates work only in that project. In other channels and in DMs it reads no project data. It no longer searches notes, contracts or meetings.",
      },
    ],
  },
  {
    version: "2.587.3",
    date: "2026-12-18",
    title: "Project access restrictions",
    highlights: [
      {
        kind: "fix",
        text: "Access restrictions that name a specific project now match that project reliably.",
      },
    ],
  },
  {
    version: "2.587.2",
    date: "2026-12-18",
    title: "Sprint numbers leave out archived items",
    highlights: [
      {
        kind: "fix",
        text: "Archived items no longer count in Sprint Planning, in Sprint Review or in a sprint's item count. When you complete a sprint, archived items stay in it instead of moving to the next sprint or the backlog. Work you archive after a sprint is completed still counts in that sprint's Review.",
      },
    ],
  },
  {
    version: "2.587.1",
    date: "2026-12-18",
    title: "Safer page redirects",
    highlights: [
      {
        kind: "fix",
        text: "Pages that send you on to another page now encode the organization and project in the address. Nothing looks different.",
      },
    ],
  },
  {
    version: "2.587.0",
    date: "2026-12-18",
    title: "Old ticket ids keep working after a move",
    highlights: [
      {
        kind: "improvement",
        text: "When a project's tickets move to another project, their old ticket ids keep working in links, search and queries.",
      },
    ],
  },
  {
    version: "2.586.0",
    date: "2026-12-18",
    title: "Current sprint tab shows only the sprint",
    highlights: [
      {
        kind: "fix",
        text: "Dashboard, Portfolio and Program boards: the Current sprint tab now shows only the current sprint, not the whole project. Pick one sprint in the filter to see that sprint instead. A line at the top says what the tab shows. Burndown and Across time are unchanged.",
      },
      {
        kind: "improvement",
        text: "When you change the query, the Current sprint tab shows a loading placeholder until the new numbers are ready.",
      },
    ],
  },
  {
    version: "2.585.2",
    date: "2026-12-18",
    title: "Sprint board and Backlog fixes",
    highlights: [
      {
        kind: "fix",
        text: "Clicking to another page right after a Sprint board opens no longer sends you back to the board.",
      },
      {
        kind: "fix",
        text: "Boards filtered by blocked or linked items now update right away when a link is added or removed, without a reload.",
      },
      {
        kind: "fix",
        text: "Dragging an item on the Backlog while a filter is on no longer changes the place of the items you can't see.",
      },
    ],
  },
  {
    version: "2.585.1",
    date: "2026-12-17",
    title: "Safer bot replies in chat",
    highlights: [
      {
        kind: "fix",
        text: "Chat bots now show the people they name as plain @names instead of person chips, so a bot reply can no longer copy the person chip in the Note-taker's link to someone's drafted plan items. A bot only shows names of people in your organization.",
      },
    ],
  },
  {
    version: "2.585.0",
    date: "2026-12-17",
    title: "Stand-up on the Sprint tab",
    highlights: [
      {
        kind: "feature",
        text: "Team layout projects: the Sprint tab has a Stand-up switch that groups the board by person and shows what changed since the last working day, new comments, and blocked work.",
      },
    ],
  },
  {
    version: "2.584.0",
    date: "2026-12-17",
    title: "Cosmo drafts larger plans",
    highlights: [
      {
        kind: "improvement",
        text: "Cosmo now drafts larger plans for review instead of creating many items one by one.",
      },
    ],
  },
  {
    version: "2.583.0",
    date: "2026-12-17",
    title: "Team layout: the Dashboard by team",
    highlights: [
      {
        kind: "feature",
        text: "In Team layout projects, the Dashboard can show each team side by side, and labels the panels that show the whole project or all teams.",
      },
    ],
  },
  {
    version: "2.582.0",
    date: "2026-12-16",
    title: "Team layout: the board views follow the picked team",
    highlights: [
      {
        kind: "feature",
        text: "With Team layout on, Backlog, Sprint, Planning, Review & Retro and most Dashboard panels show the picked team's work (Commitment and scope change, Carryover and predictability, the sprint history and the Program Increment views still show the whole project), the sprint picker shows one Program Increment at a time, and Backlog hides done and cancelled items until you ask for them. New items from the Sprint and Backlog boards start in the picked team, a team picked just before a reload or page close is still saved, and long team names no longer push the tabs off the header.",
      },
    ],
  },
  {
    version: "2.581.0",
    date: "2026-12-16",
    title: "Schedule Slippage on the project dashboard",
    highlights: [
      {
        kind: "improvement",
        text: "The dashboard's Overdue card is now called Schedule Slippage. Click it to see the late items grouped by status.",
      },
      {
        kind: "fix",
        text: "The number may be lower than before. It no longer counts cancelled items, items in a done status, or items due today. Saved counter, KPI and gauge widgets on this number change the same way.",
      },
    ],
  },
  {
    version: "2.580.0",
    date: "2026-12-16",
    title: "Team layout for projects",
    highlights: [
      {
        kind: "feature",
        text: "Projects can now use a Team layout: seven fixed tabs and a team picker that chooses each team's boards. A project manager turns it on in project settings. It is off for every project until then.",
      },
    ],
  },
  {
    version: "2.579.0",
    date: "2026-12-15",
    title: "Cosmo drafts plans",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo can draft a plan of work items for you to review. Nothing in a draft is created until you click Create.",
      },
    ],
  },
  {
    version: "2.578.0",
    date: "2026-12-15",
    title: "Create planned items",
    highlights: [
      {
        kind: "feature",
        text: "Create all planned items together with one click, after you review them.",
      },
    ],
  },
  {
    version: "2.577.0",
    date: "2026-12-15",
    title: "Saving project settings together",
    highlights: [
      {
        kind: "improvement",
        text: "Saving project settings at the same time as someone else no longer undoes their change to a different setting.",
      },
    ],
  },
  {
    version: "2.576.3",
    date: "2026-12-15",
    title: "Library updates",
    highlights: [
      {
        kind: "improvement",
        text: "Updated many of the libraries the app is built on to their latest minor and patch releases, with their bug and security fixes. No change to how the app works.",
      },
    ],
  },
  {
    version: "2.576.2",
    date: "2026-12-15",
    title: "Automation limits and items created together",
    highlights: [
      {
        kind: "improvement",
        text: "Automation rules now count a group of items created together as one run toward their rate limit.",
      },
    ],
  },
  {
    version: "2.576.1",
    date: "2026-12-14",
    title: "Planning and Review count an item's own team",
    highlights: [
      {
        kind: "fix",
        text: "Sprint Planning and Sprint Review filtered by team now count an item's own team, as the board does. Items on the team count even when assigned to someone else, and Review no longer lists items from another project.",
      },
    ],
  },
  {
    version: "2.576.0",
    date: "2026-12-14",
    title: "Preview planned items on a timeline and against capacity",
    highlights: [
      {
        kind: "feature",
        text: "Preview planned items on a timeline and against each sprint's capacity.",
      },
    ],
  },
  {
    version: "2.575.0",
    date: "2026-12-10",
    title: "Start planning many work items at once",
    highlights: [
      {
        kind: "feature",
        text: "Start planning many work items at once: draft Epics, Features and Stories in one grid and check them. Creating them comes next.",
      },
    ],
  },
  {
    version: "2.574.0",
    date: "2026-12-10",
    title: "Groundwork for planning many work items at once",
    highlights: [
      {
        kind: "improvement",
        text: "Behind the scenes: groundwork for planning many work items at once. Nothing changes on screen yet.",
      },
    ],
  },
  {
    version: "2.573.2",
    date: "2026-12-10",
    title: "People, activity, chat and files load faster",
    highlights: [
      {
        kind: "improvement",
        text: "People lists, activity, chat, files, sprint capacity, project cards and the Team page no longer carry a copy of each person's profile picture. Pictures load once and are reused, so these pages load faster.",
      },
      {
        kind: "improvement",
        text: "For API users: `avatarUrl` and `authorAvatarUrl` across the rest of `/api/v1` (members, projects, sprint capacity, activity, project comments, deliverables, documents and their comments and shares, attachments, feedback comments, chat) now follow the rule from 2.565.1: `null`, an absolute URL, or a path to resolve against your Cosmos origin and fetch with the `read` scope (send Cosmos credentials only there). A `data:` image can still appear for unsupported formats, for people outside your key's reach, for keys without `read`, or if looking up the path fails. `/me` and the org JSON export keep the picture itself.",
      },
    ],
  },
  {
    version: "2.573.1",
    date: "2026-12-10",
    title: "Work items and the Issues list load faster",
    highlights: [
      {
        kind: "improvement",
        text: "Work item details, comments, the Issues list and its filters no longer carry a copy of each person's profile picture. Pictures load once and are reused, so these pages load faster.",
      },
      {
        kind: "improvement",
        text: "For API users: `avatarUrl` and `authorAvatarUrl` on work items (a single item, create, update, merge, comments, search, the CQL query and the filter facets) now follow the rule from 2.565.1: `null`, an absolute URL, or a path to resolve against your Cosmos origin and fetch with the `read` scope (send Cosmos credentials only there). A `data:` image can still appear for unsupported formats, for people outside your key's reach, or for keys without `read`.",
      },
    ],
  },
  {
    version: "2.573.0",
    date: "2026-12-09",
    title: "Command palette finds Labels, Reports, Past timesheets and Time off",
    highlights: [
      {
        kind: "fix",
        text: "Press Ctrl+K (⌘K) and type the page's name to jump to Labels, Analytics reports, Past timesheets or Time off. They show only for people allowed to open them.",
      },
    ],
  },
  {
    version: "2.572.0",
    date: "2026-12-08",
    title: "Confirm or cancel many of the assistant's proposals with a button",
    highlights: [
      {
        kind: "feature",
        text: "Many actions the assistant proposes now have Confirm and Cancel buttons. The proposal shows exactly what will happen, read from what was proposed, not from the assistant's description. Actions whose full effect can't be shown on the proposal still wait for you to reply yes or no.",
      },
      {
        kind: "improvement",
        text: "Emails the assistant sends for you are now plain text, exactly as shown before you confirm, including your signature.",
      },
    ],
  },
  {
    version: "2.571.0",
    date: "2026-12-08",
    title: "The assistant can read approved HubSpot records",
    highlights: [
      {
        kind: "feature",
        text: "Once the integration engine is turned on for your organization and HubSpot is connected, the assistant can read approved HubSpot records such as contacts, companies, deals, tickets and owners. Read-only chat bots can use it too. Until then, nothing changes.",
      },
    ],
  },
  {
    version: "2.570.1",
    date: "2026-12-07",
    title: "The assistant follows the app's access rules",
    highlights: [
      {
        kind: "fix",
        text: "The assistant now follows the same access rules as the app for search, comments, contacts, meetings, OKRs and time entries.",
      },
    ],
  },
  {
    version: "2.570.0",
    date: "2026-12-04",
    title: "The assistant asks before acting in other apps",
    highlights: [
      {
        kind: "improvement",
        text: "The assistant now asks you to confirm before it sends an email, posts to Slack, creates a Jira issue, updates a calendar event, changes data in a connected app, or opens a link you didn't give it. The request shows the recipients, address or link it will use.",
      },
      {
        kind: "improvement",
        text: "The assistant's tools for other apps now follow your own access.",
      },
      {
        kind: "improvement",
        text: "Chat bots in channels no longer send email, post to Slack, create Jira issues or update calendar events. Ask the assistant in your own conversation instead, where it can check with you first.",
      },
    ],
  },
  {
    version: "2.569.0",
    date: "2026-11-30",
    title: "Routines: scheduled checks for duplicates and stale items",
    highlights: [
      {
        kind: "feature",
        text: "New Routines page: have the assistant check your projects every day, on weekdays or once a week for possible duplicate items and for items whose status hasn't changed in a number of days you choose.",
      },
      {
        kind: "feature",
        text: "Each routine runs with your own current access, shows only you what it found, and tells you in the bell when something new turns up. Merge a duplicate, mark a pair as not a duplicate, or ask the assistant about the findings in one click.",
      },
      {
        kind: "improvement",
        text: "Admins can see every routine in the organization on the Agent policy page, pause or delete one, and turn routines off for everyone. Routines use no AI model and never change your items.",
      },
    ],
  },
  {
    version: "2.568.0",
    date: "2026-11-30",
    title: "Choose which roles can create API keys",
    highlights: [
      {
        kind: "feature",
        text: "Settings, API keys now has a \"Who can create API keys\" card: turn API keys on or off for billing admins, members, viewers and guests one role at a time. Owners and admins always can. A turned-off role's existing keys stop working until you turn it back on; they are not deleted.",
      },
      {
        kind: "improvement",
        text: "\"Members can create their own API keys\" moved into that card. It shows on the Security page too and saves on its own, so the Security page's Save button no longer changes it.",
      },
      {
        kind: "fix",
        text: "If someone else changed who can create API keys after you opened the card (or your browser showed an old copy of the page), saving no longer undoes their change. The card shows the current settings instead, so you can check them and save again.",
      },
    ],
  },
  {
    version: "2.567.0",
    date: "2026-11-30",
    title: "The assistant knows what you have open",
    highlights: [
      {
        kind: "feature",
        text: "The assistant now knows which project, board and work item you have open, and the board's filters, so \"move this to Done\" or \"what's blocking these?\" just work. It knows assignee and board-column filters by name; type, label and other status filters only when your organization has the query language on (otherwise it just knows the board is filtered). A row above the message box shows what it will use: remove any part with its ×, or turn it off. It only ever uses what you and its own tools can already see, and your search text is never sent.",
      },
    ],
  },
  {
    version: "2.567.3",
    date: "2026-11-30",
    title: "Lists stay on screen when a refresh fails",
    highlights: [
      {
        kind: "fix",
        text: "If a background refresh fails (for example while the server restarts), Work Items, Goals and its Objectives panel, Milestones and the Sprint Planning Capacity tab now keep what you were looking at, with a \"Couldn't refresh\" notice, instead of replacing it with an error. The notice clears on the next good refresh. Boards already worked this way.",
      },
      {
        kind: "fix",
        text: "When Notes, the CRM pipeline or the Capacity tab can't load at all, the error now has a \"Try again\" button.",
      },
      {
        kind: "fix",
        text: "The Link work items list on a milestone keeps its items when a refresh fails, and hides them if you no longer have access, until a refresh succeeds.",
      },
    ],
  },
  {
    version: "2.567.2",
    date: "2026-11-30",
    title: "Enter in the command palette opens your search result",
    highlights: [
      {
        kind: "fix",
        text: "In Ctrl+K (⌘K), typing a few letters without '>' no longer puts an unrelated page above your search results. Pages now match from the start of a word, with exact names first, so 'ed' or 'art' leaves Enter to the first search result, while 'api keys' or 'settings api' still find API Keys. The hint now says you can type a page name.",
      },
    ],
  },
  {
    version: "2.566.1",
    date: "2026-12-01",
    title: "Security update for a build-time dependency",
    highlights: [
      {
        kind: "fix",
        text: "Updated a dependency used by build and developer tools to a release that fixes a newly reported command-injection issue on Windows. No change to how the app works.",
      },
    ],
  },
  {
    version: "2.566.0",
    date: "2026-11-30",
    title: "The assistant stays on top, stays put, and can be minimized",
    highlights: [
      {
        kind: "fix",
        text: "Full-screen timelines and presentations no longer hide the assistant, and on desktop, toasts and the Preferences save bar no longer slide underneath an open side panel.",
      },
      {
        kind: "fix",
        text: "The assistant's button stays in the same corner instead of moving around the page. Pages leave room at the bottom so nothing is stuck underneath it.",
      },
      {
        kind: "feature",
        text: "Minimize the assistant (or any side panel) to a slim tab on the right edge to get the corner of the screen back. While minimized, the assistant keeps your conversation and anything you were typing (opening another panel replaces it, as before), and the tab is remembered after a reload. Escape now minimizes instead of closing.",
      },
    ],
  },
  {
    version: "2.565.2",
    date: "2026-11-30",
    title: "Command palette reaches every page you can open",
    highlights: [
      {
        kind: "fix",
        text: "Press Ctrl+K (\u2318K) and type a page name, e.g. \"API keys\", to jump to any Settings page or sidebar page. The palette no longer offers pages your role can't open or create actions it can't use (New board still shows on project pages, where a project lead can add boards), and it hides the sections your organization has turned off or hidden from the sidebar.",
      },
    ],
  },
  {
    version: "2.565.1",
    date: "2026-11-24",
    title: "Boards load faster and stay on screen when a refresh fails",
    highlights: [
      {
        kind: "improvement",
        text: "A board's list of work items no longer carries a copy of each assignee's profile picture on every card. On a large board where a few busy people had uploaded pictures, that made the list many megabytes and slowed every load and every live refresh. Each picture is now fetched once and reused, and the project's teams list works the same way.",
      },
      {
        kind: "improvement",
        text: "For API users: `avatarUrl` on a project's work-items list is now one of `null`, an absolute http(s) URL (unchanged), or a path such as `/api/v1/orgs/{orgId}/users/{userId}/avatar?v=\u2026` to resolve against your Cosmos origin (scheme and host only, not the `/api/v1` base). Fetching it needs the `read` scope; send your Cosmos credentials only to that origin. Creating, merging, reading or updating a single work item still return the picture inline for now.",
      },
      {
        kind: "fix",
        text: "If a board's background refresh fails (for example while the server restarts), the board you were looking at now stays on screen with a \"Couldn't refresh\" notice, instead of being replaced by \"Failed to load board\". The notice clears on the next good refresh. This covers Kanban, Sprint, Table, Timeline, Calendar, Dashboard, Backlog, RAID, OKR and ceremony boards.",
      },
      {
        kind: "fix",
        text: "When a board can't load at all, it now offers \"Try again\". A ceremony board whose sprint list fails to load says so, rather than \"No sprints yet\".",
      },
    ],
  },
  {
    version: "2.565.0",
    date: "2026-11-23",
    title: "New work items are assigned to you by default",
    highlights: [
      {
        kind: "feature",
        text: "When you create a work item, you're now picked as its assignee to start with — in the New work item form and in Cmd+K's quick create. Untick yourself, or pick Unassigned, to leave it with nobody. A duplicated item still keeps the original's assignees.",
      },
      {
        kind: "feature",
        text: "A sub-item added from an item's detail panel starts with the parent's assignees. If one of them can't take it, the sub-item is created unassigned and you're told.",
      },
    ],
  },
  {
    version: "2.564.3",
    date: "2026-11-23",
    title: "New work items show up on the Kanban board straight away",
    highlights: [
      {
        kind: "fix",
        text: "Creating a work item from a Kanban board no longer leaves the board stuck on its loading placeholder until you refresh the page. The new card now appears straight away, and the cards already on the board stay put while it does.",
      },
    ],
  },
  {
    version: "2.564.2",
    date: "2026-11-23",
    title: "Whiteboards stop overwriting each other, and Foreman's controls check your role",
    highlights: [
      {
        kind: "fix",
        text: "Opening a whiteboard no longer saves it, and a save can no longer replace a newer one. When two people draw on the same board at once, each save names the version it started from; if the board has moved on, your canvas merges the other changes in, says the screen changed, and saves the merge. Leaving the page now keeps your last stroke instead of dropping it.",
      },
      {
        kind: "fix",
        text: "View-only collaborators, and people your organization's policy stops from editing items, can no longer change a board's drawing.",
      },
      {
        kind: "feature",
        text: "A Foreman build that runs out of time keeps its work, and the next attempt continues from it instead of starting over. Environment files, keys, credentials, logs and build output are never kept, and nothing is kept at all if a secret scan finds something.",
      },
      {
        kind: "fix",
        text: "Foreman's deployment-wide settings and its restart now need a system administrator. Build transcripts, and grooming Apply and Undo, need an owner or admin role in the organization plus edit rights on the item's own project, so your access rules apply to them. Anyone else sees why rather than the control.",
      },
      {
        kind: "fix",
        text: "After a deploy, Foreman's update status stays readable, so what administrators see no longer goes stale until someone repairs a file by hand.",
      },
    ],
  },
  {
    version: "2.564.1",
    date: "2026-11-19",
    title: "Choose Azure Blob Storage when installing",
    highlights: [
      {
        kind: "improvement",
        text: "Behind the scenes: the Docker Compose and Kubernetes installs can now be set to keep uploaded files in Azure Blob Storage. Existing installs keep their current storage.",
      },
    ],
  },
  {
    version: "2.564.0",
    date: "2026-11-19",
    title: "Store files in Azure Blob Storage",
    highlights: [
      {
        kind: "feature",
        text: "Cosmos can now keep uploaded files, logos and attachments in Azure Blob Storage. It can sign in with the server's own Azure identity, so no storage password has to be kept anywhere.",
      },
    ],
  },
  {
    version: "2.563.4",
    date: "2026-11-16",
    title: "Access rules apply to every assignee of a new item",
    highlights: [
      {
        kind: "fix",
        text: "Assigning several people to a new item now applies your organization's access rules to each of them, not only the first. This holds when you create, duplicate or split an item, when Cosmo creates one, and when a retro action becomes an item.",
      },
      {
        kind: "fix",
        text: "When your organization limits whom a member may create work for, Cosmo now follows the same rule as the item form. It used to refuse that member every new item.",
      },
      {
        kind: "fix",
        text: "Cosmo no longer assigns a new item to someone who has left the organization or whose account is deactivated. The item form already refused them.",
      },
      {
        kind: "fix",
        text: "Merging two items now lists their sub-items the way opening the item does, leaving out any in a project you can't open.",
      },
      {
        kind: "fix",
        text: "Saving something that points at a record deleted a moment ago now says \"This refers to something that no longer exists.\" instead of showing a server error. Deleting something other records still use says \"This is still in use by other records.\"",
      },
      {
        kind: "fix",
        text: "An item made from a retro action now shows the action's owner under Assignees. It used to open as unassigned.",
      },
    ],
  },
  {
    version: "2.563.3",
    date: "2026-11-16",
    title: "Web framework patch",
    highlights: [
      {
        kind: "improvement",
        text: "Behind the scenes: updated the web framework to its latest patch release.",
      },
    ],
  },
  {
    version: "2.563.2",
    date: "2026-11-16",
    title: "Cosmo invites people to meetings, an Upcoming section, and menus on hover",
    highlights: [
      {
        kind: "fix",
        text: "Cosmo can now invite people when it schedules a meeting, and can make it a Teams meeting. The meeting is sent right away to the Outlook calendar of each invited person who has connected Outlook, and a Teams meeting also to yours, as its host. Cosmo tells you the copies are on their way. Before, Cosmo couldn\u2019t invite anyone, so a meeting it made reached no one\u2019s Outlook until someone added attendees in the app.",
      },
      {
        kind: "fix",
        text: "Adding a Google Meet to a meeting now updates its copies in attendees\u2019 Outlook calendars right away, with the Meet link.",
      },
      {
        kind: "fix",
        text: "The meetings list has a new Upcoming section for meetings after this week. They used to be listed under Past. Today, This Week and Upcoming follow your own time zone and list the soonest meeting first. Past lists the most recent first.",
      },
      {
        kind: "fix",
        text: "The ⋯ menu on meeting, project, board, RAID and contact cards, and on the hidden board tabs, now appears when you point at the card. Before, it showed only when you tabbed to it or right-clicked. In the team, contracts and finance tables it appears when you point anywhere on the row, not only at its last cell.",
      },
    ],
  },
  {
    version: "2.563.1",
    date: "2026-11-16",
    title: "Signing in takes you back to the page you opened",
    highlights: [
      {
        kind: "fix",
        text: "If you open a link to a Cosmos page while signed out, signing in now takes you to that page instead of the home page. This works with a password, Google, Microsoft and your organization's single sign-on. Single sign-on takes you back only to a page in that organization, and to the organization's home otherwise.",
      },
      {
        kind: "fix",
        text: "The forgot-password form now tells you when a reset link could not be sent, so you can try again. It used to say a link was on its way whatever happened.",
      },
      {
        kind: "fix",
        text: "Asking an organization for an account too many times for the same address now asks you to wait and try again. It used to say the request was sent when it had not been.",
      },
      {
        kind: "fix",
        text: "View original in the file viewer now shows PDF files. They were blocked from showing inside the page. Other files still cannot be shown inside another page.",
      },
    ],
  },
  {
    version: "2.563.0",
    date: "2026-11-16",
    title: "Team filters work for teams of any size",
    highlights: [
      {
        kind: "fix",
        text: "Filtering by team with the query language (team = X, team != X, team IS EMPTY, assignee IN membersOf(X)) no longer fails as too broad when a team is very large. The filter used to list every member of every team inside the query.",
      },
      {
        kind: "fix",
        text: "A board filtered by team (team = X, or a person field IN membersOf(X)) no longer sends your browser the user ID of everyone on the team. Those IDs reached guests too.",
      },
      {
        kind: "fix",
        text: "On a board filtered by team, a card assigned to someone on the team now appears as soon as the change is saved, and one reassigned away leaves, without reloading. When the server takes too long to filter a board, the board now says to try again instead of asking you to narrow it to a project or sprint it is already on.",
      },
      {
        kind: "fix",
        text: "Duplicating an item now copies all of its assignees, for its sub-items too. The copy used to show as unassigned. Anyone who has left the organization is left off the copy.",
      },
      {
        kind: "fix",
        text: "Merging an item no longer fails when the duplicate names an assignee who has left the organization or no longer exists. They are left off the item it merges into.",
      },
      {
        kind: "fix",
        text: "Duplicating an item now needs permission to read it, and copying its sub-items needs permission to create each of them, as creating them would.",
      },
    ],
  },
  {
    version: "2.562.9",
    date: "2026-11-16",
    title: "Steadier releases",
    highlights: [
      {
        kind: "fix",
        text: "Behind the scenes: building a release now uses less than half the memory it did, so a release is less likely to fail partway and wait for a retry before it reaches you.",
      },
    ],
  },
  {
    version: "2.562.8",
    date: "2026-11-16",
    title: "Password reset, tightened",
    highlights: [
      {
        kind: "fix",
        text: "The password reset page keeps its link to itself. Its address is no longer passed on to other pages or written to error reports.",
      },
      {
        kind: "fix",
        text: "A workspace\u2019s web address can no longer be \u201cteams\u201d or \u201creset-password\u201d. Built-in pages already use those, so the workspace\u2019s own pages would have been out of reach.",
      },
    ],
  },
  {
    version: "2.562.7",
    date: "2026-11-16",
    title: "Password reset links work again",
    highlights: [
      {
        kind: "fix",
        text: "The link in a password reset email now opens the page for choosing a new password. Before, it went to the sign-in page, so a signed-out person had no way to reset.",
      },
    ],
  },
  {
    version: "2.562.6",
    date: "2026-11-16",
    title: "Clearer for screen readers and easier to read",
    highlights: [
      {
        kind: "fix",
        text: "Screen readers now say what a board card\u2019s number and picture mean: \u201c5 points\u201d and \u201cassigned to\u201d the person\u2019s name.",
      },
      {
        kind: "fix",
        text: "When a board card has more than one assignee, screen readers now say \u201c1 more assignee\u201d and the other person\u2019s name, instead of \u201cplus 1\u201d.",
      },
      {
        kind: "fix",
        text: "In the Work Items list, a status, priority or assignee cell is read as one phrase, such as \u201cTo Do, change status\u201d, without a stray pause in the middle.",
      },
      {
        kind: "fix",
        text: "The edit and delete buttons in the reports list now say which report they act on.",
      },
      {
        kind: "fix",
        text: "Buttons whose spoken name left out the words they show now include them, so people who control the app by voice can say what they see. This covers the role chips on the Team page, the Program Increment buttons on the sprint board, a workflow move\u2019s Rules button, the chat channel header, the payroll supervisors button and the options in searchable pickers.",
      },
      {
        kind: "fix",
        text: "Form error messages and the Blocked badge in the light theme use a darker colour, so they are easier to read.",
      },
      {
        kind: "fix",
        text: "Small grey text in the default theme is easier to read: a little darker in light mode and a little lighter in dark mode. This includes the item counts on calendar days, the tags on RAID cards, the selected file in the files list and the scopes in the Create API key dialog.",
      },
      {
        kind: "fix",
        text: "In Payroll, a person\u2019s Supervisor button no longer says \u201c\u2014 none \u2014\u201d before their supervisors have loaded. It says \u201cEdit\u201d until you open it, then who supervises them.",
      },
      {
        kind: "fix",
        text: "A click made just after moving to another page now works. Before, the page change ignored clicks for about a quarter of a second.",
      },
      {
        kind: "fix",
        text: "On the Security settings page, the Active Sessions heading now sits at the right level, so screen reader users can move through the page by heading.",
      },
    ],
  },
  {
    version: "2.562.5",
    date: "2026-11-16",
    title: "Program calendar events on the right day",
    highlights: [
      {
        kind: "fix",
        text: "A timed event on the program calendar now shows on the day it is held in its own time zone. Before, an evening event in a zone west of UTC, such as 7 PM in Los Angeles, showed on the next day in the week and month views, and could be missing from the day view.",
      },
      {
        kind: "fix",
        text: "Opening and saving a timed event now keeps its date and time in the event\u2019s own time zone, as the form says. Before, the date could move by a day and the time could shift by your computer\u2019s offset.",
      },
      {
        kind: "fix",
        text: "With a project picked, the category counts on the calendar now count that project\u2019s events under the same filters as the calendar, not the whole organization\u2019s.",
      },
      {
        kind: "fix",
        text: "If you can see a project but can\u2019t add events to it, a new event now goes on the organization\u2019s calendar and the form says so, instead of failing with an error when you save.",
      },
      {
        kind: "fix",
        text: "Saving an event with a time zone the calendar doesn\u2019t recognize is now refused, and the message names the time zone. Before, it was saved, and one such event could stop the calendar from loading for everyone.",
      },
      {
        kind: "fix",
        text: "The program calendar now marks today, and opens on, your own date. Before, in the evening in a time zone west of UTC, it marked tomorrow, and on the last evening of a month it opened on the next month.",
      },
      {
        kind: "fix",
        text: "An event saved earlier with a time zone the calendar doesn\u2019t recognize can be edited and saved again. It is shown in UTC, and is now saved in UTC. Before, saving it failed every time, and an all-day event had no way to change its time zone.",
      },
      {
        kind: "fix",
        text: "A time zone is saved as you entered it, trimmed and with its capitalization fixed, so \u201camerica/chicago\u201d is saved as America/Chicago. A bare UTC offset such as +05:30 is refused, and the message names it, because not every browser can show one.",
      },
      {
        kind: "fix",
        text: "Through the API, clearing the person who leads an event no longer clears the team that leads it, and clearing the team no longer clears the person.",
      },
    ],
  },
  {
    version: "2.562.4",
    date: "2026-11-16",
    title: "Table board item count",
    highlights: [
      {
        kind: "fix",
        text: "A Table board’s item count now counts the rows it shows. On a board scoped by a query or a saved filter, it counted every item in the project instead, and it now reads, for example, “12 of 140 items”.",
      },
    ],
  },
  {
    version: "2.562.3",
    date: "2026-11-16",
    title: "Sign-in sessions are stored hashed",
    highlights: [
      {
        kind: "fix",
        text: "Cosmos now stores only a one-way hash of each sign-in session, never the value your browser holds. Signing in, signing out, signing out your other sessions and an admin ending a session all work as before. Anyone who signs in during the few seconds the update takes to roll out may be asked to sign in once more, and going back to an earlier version after this update signs everyone out.",
      },
    ],
  },
  {
    version: "2.562.2",
    date: "2026-11-16",
    title: "Cosmo is clearer about what it did",
    highlights: [
      {
        kind: "fix",
        text: "When Cosmo asks for your yes before a change, its chip now reads \u201cProposed\u201d instead of \u201cRan\u201d, because nothing has changed yet. A call that was refused reads \u201cNot done\u201d.",
      },
      {
        kind: "fix",
        text: "A preview of a single change, such as adding someone to a team, now counts the one thing it changes, not the project and team it names as well.",
      },
      {
        kind: "fix",
        text: "In a chat where results are withheld from Cosmo, it is now told when a tool refused, and why when the reason is safe to show, instead of being handed an empty result.",
      },
      {
        kind: "fix",
        text: "Asking Cosmo for the saved views of a project you can\u2019t see now gives an empty list, the same as the app, instead of saying the project doesn\u2019t exist.",
      },
      {
        kind: "fix",
        text: "The label on a deleted item\u2019s card in Cosmo\u2019s chat is easier to read.",
      },
    ],
  },
  {
    version: "2.562.1",
    date: "2026-11-16",
    title: "OKRs show where the work really is",
    highlights: [
      {
        kind: "fix",
        text: "A key result whose linked work items are all done now shows Done, on the OKR board, through the API and to Cosmo. It used to keep showing In Progress. A key result without linked items keeps the status you set.",
      },
      {
        kind: "fix",
        text: "Saving an objective now answers with its real progress. It used to answer with an old number after a linked item finished or a key result was added, deleted, linked or unlinked.",
      },
      {
        kind: "fix",
        text: "A cancelled objective past its due date shows as Cancelled, not Behind, on its card, in what depends on it, and to Cosmo.",
      },
      {
        kind: "fix",
        text: "An OKR progress bar at 0% now shows its empty track, in light and dark themes, and a key result\u2019s actions menu has a name screen readers can announce.",
      },
    ],
  },
  {
    version: "2.562.0",
    date: "2026-11-16",
    title: "Trusted domains for Microsoft sign-in",
    highlights: [
      {
        kind: "feature",
        text: "Admins can list their organization\u2019s email domains in Admin \u2192 Sign-in providers. When a member of your Microsoft tenant signs in with Microsoft for the first time, sign-in matches them to their existing account on one of those domains. Until now this needed a change to the server\u2019s settings.",
      },
      {
        kind: "fix",
        text: "Sign-in providers now warns when Microsoft sign-in has no trusted domains. Without them, people who already have an account can be refused with \u201cYour administrator needs to finish setting up Microsoft sign-in\u201d.",
      },
    ],
  },
  {
    version: "2.561.15",
    date: "2026-11-14",
    title: "Errors say what went wrong",
    highlights: [
      {
        kind: "fix",
        text: "When a save, move or delete is refused, the message now gives the reason the server gave, such as a name that is already taken or a sprint that can\u2019t join that Program Increment, instead of a general \u201cCouldn\u2019t save\u201d message.",
      },
      {
        kind: "fix",
        text: "A form that fails a check now names the field and what is wrong with it, instead of saying \u201cInvalid request\u201d.",
      },
      {
        kind: "fix",
        text: "A request whose body isn\u2019t valid JSON is now answered as a bad request (400) with that reason, instead of a server error (500). This matters most to anyone calling the API directly.",
      },
    ],
  },
  {
    version: "2.561.14",
    date: "2026-11-14",
    title: "Inviting someone back brings them back",
    highlights: [
      {
        kind: "fix",
        text: "Inviting back someone who was removed from your organization now lets them in when they sign in, with the role in the invitation and the work roles and projects they had. Before, the invitation disappeared at their sign-in and they stayed out, with nothing to say why. Their old API keys and calendar links stay ended.",
      },
      {
        kind: "fix",
        text: "An invitation now reaches its person whatever capital letters their address was written with.",
      },
      {
        kind: "fix",
        text: "Inviting someone back, or resending their invitation, needs the same access as re-adding them from the members list: it counts the work roles and extra permissions they would get back.",
      },
      {
        kind: "fix",
        text: "Removing someone from your organization also cancels their invitations to it. An invitation sent before someone was removed no longer brings them back; send them a new one.",
      },
    ],
  },
  {
    version: "2.561.13",
    date: "2026-11-14",
    title: "People removed from an organization leave its lists",
    highlights: [
      {
        kind: "fix",
        text: "Someone removed from your organization no longer appears in project member lists, team rosters or a work role\u2019s holders, and is no longer counted in the member counts on projects and work roles. Cosmo no longer lists them either.",
      },
      {
        kind: "fix",
        text: "Someone removed from your organization can no longer be added to a team, by you or by Cosmo, and their project role can no longer be changed from the staffing register.",
      },
      {
        kind: "fix",
        text: "Saving a work role\u2019s list of holders no longer takes the role away from people who were removed from the organization, so re-adding someone brings their work roles back as intended.",
      },
      {
        kind: "improvement",
        text: "Sprint planning, sprint reviews, the team filter and team swimlanes count only current members as a team\u2019s people. Work still assigned to someone who was removed, and that names no team, now shows under \u201cNo team\u201d until it is reassigned.",
      },
    ],
  },
  {
    version: "2.561.12",
    date: "2026-11-14",
    title: "Menus offer only what you may use",
    highlights: [
      {
        kind: "fix",
        text: "Buttons and menus now follow your full access in each organization, including what a work role adds, what an admin set for you, and what your organization restricts. Before, they followed your role alone, so a viewer whose work role allows chat saw no way into it.",
      },
      {
        kind: "fix",
        text: "The command menu and the phone's bottom bar show Chat only to people who may use chat. The command menu also hides Notes and Meetings from guests, as the top bar already did.",
      },
      {
        kind: "fix",
        text: "Inviting someone, or changing a member's role, now offers only the roles you may give. A member who manages members through a work role is no longer offered Admin or Billing admin, which were refused when picked.",
      },
    ],
  },
  {
    version: "2.561.11",
    date: "2026-11-14",
    title: "Single sign-on checks where it connects, and the Microsoft setup note says only what's known",
    highlights: [
      {
        kind: "fix",
        text: "Single sign-on now connects to an organization's identity provider under the same address rules as every other outside URL: never to link-local or cloud metadata addresses, and to a private address only inside the ranges the instance's operator lists in SSO_ALLOW_PRIVATE_CIDRS, a new list for identity providers alone. That covers the discovery request and every later request to the provider. OUTBOUND_ALLOW_PRIVATE_CIDRS stays the list for the endpoints org admins configure, and neither list opens a range to the other side. An operator whose identity provider is on a private network must list its range in SSO_ALLOW_PRIVATE_CIDRS, or sign-in through it fails.",
      },
      {
        kind: "improvement",
        text: "The Helm chart can now set SSO_ALLOW_PRIVATE_CIDRS through the sso.allowPrivateCidrs value, and OUTBOUND_ALLOW_PRIVATE_CIDRS through the outbound.allowPrivateCidrs value. Both are empty by default, so existing installs render unchanged.",
      },
      {
        kind: "fix",
        text: "When MICROSOFT_TRUSTED_DOMAINS is unset, the note the server logs at start no longer tells you to add the xms_edov claim as if it were missing. The server can't see the app registration, so the note now says what linking rests on, and to act only if sign-ins are refused for it.",
      },
    ],
  },
  {
    version: "2.561.10",
    date: "2026-11-14",
    title: "Boards answer the same way through the app and the assistant",
    highlights: [
      {
        kind: "fix",
        text: "Opening, renaming or deleting a board in a project you cannot see now says the board was not found, the same answer as for a board that does not exist. Changing its columns already did; the rest said access was denied.",
      },
      {
        kind: "improvement",
        text: "The assistant now says which boards you made, the same way the board list in the app does, without naming who made the others. It reads a project's boards from the same list the app shows, so the two cannot disagree about which boards you can see.",
      },
    ],
  },
  {
    version: "2.561.9",
    date: "2026-11-14",
    title: "Everyone you assign is told",
    highlights: [
      {
        kind: "fix",
        text: "Giving a work item several assignees at once, as its Assignees picker does, now tells each person newly added. Before, none of them were told. Nobody already assigned is told again, including someone moved to the front, and you're never told about your own change.",
      },
      {
        kind: "fix",
        text: "A mention in a note now follows who can read the note, the same people the note itself lets in.",
      },
      {
        kind: "fix",
        text: "Outlook Calendar now keeps a meeting only for the people its page lets in, including any access policy on reading meetings.",
      },
    ],
  },
  {
    version: "2.561.8",
    date: "2026-11-14",
    title: "Know when an assignee can't see the project",
    highlights: [
      {
        kind: "improvement",
        text: "In a work item's Assignees picker, anyone who can't see the item's project is marked \"Can't see this project\". Assigning one of them still works, and now says that they can't open the item and won't be notified. Assign to, on the Work Items page, says the same in its confirmation.",
      },
      {
        kind: "fix",
        text: "A meeting invitation now reaches only people who can see the meeting, the same people its page lets in. Before, someone added to a meeting in a project they couldn't see was still told about it.",
      },
    ],
  },
  {
    version: "2.561.7",
    date: "2026-11-14",
    title: "A project's chat channel follows who can see the project",
    highlights: [
      {
        kind: "fix",
        text: "A chat channel tied to a project that only its team can see is now shown only to people who can see that project. Others no longer find it in their channel list, in Browse channels or in chat search, and can't join it, read it or post to it, even if they were added to it before.",
      },
      {
        kind: "fix",
        text: "Someone who loses access to the project loses its channel too, and gets it back when they can see the project again. Until then they get no notifications or unread counts from it, its messages don't appear as mention backlinks for them, and Cosmo won't answer them in it.",
      },
      {
        kind: "fix",
        text: "A channel you join while chat is open now shows new messages straight away, without reloading the page. A project channel you can no longer see stops sending you messages within a minute.",
      },
      {
        kind: "fix",
        text: "The duplicate-message check, which keeps a message resent after a dropped connection from posting twice, now matches the channel and author too.",
      },
    ],
  },
  {
    version: "2.561.6",
    date: "2026-11-14",
    title: "Restrictions and removals apply consistently",
    highlights: [
      {
        kind: "fix",
        text: "When your organization restricts approving time, the people it restricts are no longer sent timesheets to approve and are no longer offered as supervisors. Someone already named as a supervisor stays listed so you can remove them.",
      },
      {
        kind: "fix",
        text: "Sending a member a password reset now has the same limit as changing or removing them: you can send one only to someone whose access you could have granted. A member who manages members through a work role can no longer send one to an admin or an owner.",
      },
      {
        kind: "fix",
        text: "A completed password reset is now recorded in the audit log of every organization the account belongs to, not only the first. An organization the person has left gets no record.",
      },
      {
        kind: "fix",
        text: "An organization you have been removed from no longer appears in your list of organizations, in the organization switcher or on the home page, and the home page no longer sends you into it. A password reset you ask for is no longer sent in its name or recorded in its audit log.",
      },
      {
        kind: "fix",
        text: "A restriction on an action, such as creating work items, no longer stops an admin from changing, removing or sending a password reset to a member whose role allows that action, or from taking away, editing or deleting a work role that allows it. Giving someone a role or a work role still counts every permission it carries.",
      },
      {
        kind: "fix",
        text: "When the team page can\u2019t send a member a password reset because their access is beyond yours, it now says so, instead of \u201cCouldn\u2019t send the reset email.\u201d",
      },
    ],
  },
  {
    version: "2.561.5",
    date: "2026-11-14",
    title: "Links between records stay inside your organization",
    highlights: [
      {
        kind: "fix",
        text: "A widget in a board template can now only sit under another widget of the same template.",
      },
      {
        kind: "fix",
        text: "Your default board must now be a board you can open, and your theme must be one of your organization's themes or a built-in one.",
      },
      {
        kind: "fix",
        text: "Sprint capacity can now only be set for current members of your organization.",
      },
      {
        kind: "fix",
        text: "Every change to a work item now checks that its parent, sprint and team are in the item's own project, and its type and assignee in its organization, whichever screen, import or automation made the change.",
      },
      {
        kind: "fix",
        text: "Merging two work items now moves only your organization's comments, time, files, links and sub-items, and leaves a sub-item in another project where it is.",
      },
    ],
  },
  {
    version: "2.561.4",
    date: "2026-11-14",
    title: "Cosmo follows the sprint and Program Increment rules, and asks before sharing",
    highlights: [
      {
        kind: "fix",
        text: "Cosmo can now start a sprint inside a running Program Increment. It used to count the Program Increment as another active sprint and refuse.",
      },
      {
        kind: "fix",
        text: "Cosmo now follows the same Program Increment rules as the sprint pages. It won't start a Program Increment by hand, it won't complete one while a sprint inside it is unfinished, and starting a sprint inside a Program Increment starts the Program Increment too.",
      },
      {
        kind: "fix",
        text: "Cosmo now asks for your yes before it lets more people see a note. New notes it writes start private. Letting fewer people see a note needs no yes.",
      },
      {
        kind: "fix",
        text: "Cosmo now asks for your yes before it invites anyone to a Google Calendar event. New events it creates invite no one at first. Taking someone off an event needs no yes.",
      },
      {
        kind: "fix",
        text: "A Program Increment can no longer be completed while a sprint inside it is unfinished, whether from its Complete button or through Cosmo. The message names the sprints still open.",
      },
      {
        kind: "fix",
        text: "Starting a sprint while moving it into another Program Increment now starts the Program Increment it moves into. It used to start the one the sprint was leaving.",
      },
      {
        kind: "fix",
        text: "A project's manager can now change and complete its sprints through Cosmo, as they already could in the app.",
      },
      {
        kind: "fix",
        text: "Access rules on notes now apply to Cosmo too. A person your admin has barred from editing or deleting a note can't edit it, share it or delete it through Cosmo either.",
      },
      {
        kind: "fix",
        text: "Access rules on changing or completing a sprint now apply on the sprint pages and through Cosmo alike. The sprint pages used to ignore them.",
      },
    ],
  },
  {
    version: "2.561.3",
    date: "2026-11-14",
    title: "Address and name lookups match exactly",
    highlights: [
      {
        kind: "fix",
        text: "Signing in with a password, asking for a password reset, single sign-on, invitations, account requests and the sign-in allowlist now find an account by its exact email address, ignoring case only. The same goes for project keys and organization names in links, for label, role, partner and status names, for matching rows on import, and for `=` on text fields in queries.",
      },
    ],
  },
  {
    version: "2.561.2",
    date: "2026-11-14",
    title: "Search finds % and _ as text, and retro writes are audited",
    highlights: [
      {
        kind: "fix",
        text: "Searching for % or _ in the command palette (⌘K) or the @-mention picker finds only names that contain that character. Before, either one matched every name of every kind. The same goes for the workflow simulator's item picker, the assistant's searches, and the API's search filter on CRM contacts, partners, products and a project's work items. In chat search, from:% and in:_ now look for those characters in a name too, instead of matching every author or channel.",
      },
      {
        kind: "fix",
        text: "The command palette (⌘K) and the @-mention picker run the same search, and now share one rate limit, as the Issues search has. Ordinary typing stays well inside it.",
      },
      {
        kind: "fix",
        text: "A retro action item can't be given to someone whose account is deactivated. Editing an action already refused them; adding one now does too.",
      },
      {
        kind: "fix",
        text: "Adding, editing and deleting retro notes and action items now shows in the audit log, with who did it and when. The text of a note or action stays out of the log.",
      },
    ],
  },
  {
    version: "2.561.1",
    date: "2026-11-14",
    title: "Calendar feed links follow single sign-on and member removal, and show join links",
    highlights: [
      {
        kind: "fix",
        text: "Where your organization requires single sign-on, a calendar feed link works only if you made it after signing in through the organization's single sign-on, as for an API key. Links made before, or through another sign-in, stop updating, and Settings, Preferences says so under each one. Sign in through single sign-on and create a new link there.",
      },
      {
        kind: "fix",
        text: "Removing someone from your organization now revokes their calendar feed links, as it already deleted their API keys. Adding them back, or their signing in again through single sign-on, doesn't bring the old links back. Deleting someone's account does the same in every organization they belong to. Turning on Require MFA revokes everyone's calendar feed links, and the save message says how many.",
      },
      {
        kind: "fix",
        text: "A calendar feed link is held to the organization's access restrictions for everyone, owners included. An owner's own session can still undo a restriction, but their link no longer gets past one.",
      },
      {
        kind: "fix",
        text: "Calendar feed links with sprints switched on now work. Until now such a link served nothing. A link shows only the sprints its owner may read: a rule that hides one project's sprints from someone hides them from their link too.",
      },
      {
        kind: "improvement",
        text: "A meeting in your calendar feed now carries its join links in the event's description: its video link, and its Teams link when it has one. Meetings the feed shows only as busy never do.",
      },
      {
        kind: "fix",
        text: "On a phone, screen readers now name the settings section picker, and the Revoke button on a calendar link has enough contrast to read.",
      },
    ],
  },
  {
    version: "2.561.0",
    date: "2026-11-14",
    title: "The board header takes less room",
    highlights: [
      {
        kind: "improvement",
        text: "The board header takes less room. With the query language on, a board's scope, Swimlanes, Select and New work item now sit in the filter bar's own row instead of a row underneath it. On a sprint board, the sprint's name, status, dates and progress continue the row of sprint pills. In CQL mode, Kanban and Table boards start a row higher, and a sprint board at 1280px up to two rows higher. On a phone in CQL mode the header is about half as tall. Nothing was removed. The header is never taller than before, except in CQL mode on Timeline and Dashboard boards between 628 and 639px wide: there it is up to 20px taller, because the query box now gets a full line of its own instead of being squeezed beside its buttons.",
      },
      {
        kind: "improvement",
        text: "In a board's filter bar, Clear is now an × at the right end of the search box, or of the query box in CQL mode. It shows only when there is something to clear, and still clears the search and every filter. \"Run as a query\" now appears under the search box while you type something that looks like a query. Neither one moves the board any more.",
      },
      {
        kind: "improvement",
        text: "When a board's scope is too long for its row, a More button beside it shows the whole query, so reading it no longer takes a mouse. A scope that fits is shown whole.",
      },
      {
        kind: "fix",
        text: "On a phone, the query box in CQL mode gets a line of its own. It used to be squeezed to a few letters wide beside Run query and Format.",
      },
      {
        kind: "fix",
        text: "\"Run as a query\" now opens CQL mode with what you typed in it. It used to open an empty query box, on boards and on the Work Items page.",
      },
    ],
  },
  {
    version: "2.560.4",
    date: "2026-11-14",
    title: "Exports show only what you could read in the app",
    highlights: [
      {
        kind: "fix",
        text: "The organization export (the JSON archive and each CSV) now asks for the same access as each list in the app. Without CRM access it leaves out CRM contacts, partners, products and contracts, including contracts not filed under a project. Without meeting access it leaves out meetings, and the same goes for projects, work items, sprints, notes and time entries. The archive leaves such a section out rather than listing it empty, and its CSV is refused, as revenues and expenses already were without Finance access.",
      },
      {
        kind: "fix",
        text: "Meetings, work items and sprints in the organization export follow the same rules as their lists, so a policy that hides them from you on a project hides them from your export too.",
      },
      {
        kind: "fix",
        text: "The organization archive no longer says whether each member has two-factor sign-in turned on. The app shows that to no one but the person themselves.",
      },
      {
        kind: "fix",
        text: "A project's Excel exports and its SharePoint copy leave out the vendor register, and the contract on each deliverable, unless you can read contracts on that project. The export dialog no longer offers the vendor register to someone without CRM access.",
      },
      {
        kind: "fix",
        text: "Linking a deliverable to a contract on another project, or to one you can't read, now says the contract was not found, the same as for one that doesn't exist.",
      },
      {
        kind: "fix",
        text: "Money columns in CSV exports are written as plain numbers again, not as quoted text.",
      },
    ],
  },
  {
    version: "2.560.3",
    date: "2026-11-14",
    title: "Project-limited API keys see less, and lists name only what you can see",
    highlights: [
      {
        kind: "fix",
        text: "An API key limited to some projects can no longer read or export the audit log. The log covers the whole organization, so such a key is refused, as it already was for webhooks. Org-wide keys with audit access and signed-in admins read it as before.",
      },
      {
        kind: "fix",
        text: "An API key limited to some projects now sees time only for its owner and the people on those projects. Timesheets, week statuses, the person picker, team leave, leave balances and the list of your approvers all agree. Approvers outside those projects are not named. Signed-in people and org-wide keys see the same as before.",
      },
      {
        kind: "fix",
        text: "The organization activity feed no longer shows hours logged on a project you can't open, so it no longer shows that project's name. Hours on projects you can see, and on no project, still appear.",
      },
      {
        kind: "fix",
        text: "Asking the document library for organization files only now leaves out restricted files filed in a project, as it already did for the rest.",
      },
    ],
  },
  {
    version: "2.559.0",
    date: "2026-11-13",
    title: "Your own Outlook meetings on the Program Management calendar",
    highlights: [
      {
        kind: "feature",
        text: "The Program Management calendar has an Outlook overlay. It shows the meetings in your own main Outlook calendar beside the program's events. Only you see them, and it stays off until you turn it on.",
      },
      {
        kind: "improvement",
        text: "If your Outlook calendar isn't connected, the Outlook toggle says so and links to Settings, Preferences, where you connect it. If Microsoft is busy, doesn't answer or refuses, the calendar says that too, instead of showing an empty month, and it waits no more than about ten seconds on a busy Microsoft.",
      },
      {
        kind: "improvement",
        text: "Meetings show at your own local time, all-day events keep the dates they have in Outlook, and each one opens in Outlook. Cancelled meetings are left out.",
      },
      {
        kind: "improvement",
        text: "Settings, Preferences now explains that Cosmos reads your main calendar only for this overlay. It still writes only to its own Cosmos calendar.",
      },
    ],
  },
  {
    version: "2.558.0",
    date: "2026-11-13",
    title: "A calendar in Program Management, with overlays you switch on and off",
    highlights: [
      {
        kind: "feature",
        text: "Program Management has a Calendar view beside the overview. It shows program events from every project you can see, and follows the page's project picker. With a project picked, you see that project's events and the ones for the whole organization, and a new event is filed under that project. The Categories, Owners and Filters menus work as they do on a project's calendar.",
      },
      {
        kind: "feature",
        text: "Two overlays, each on or off by itself: Events shows program events and milestones, and Agile shows Program Increments, sprints, releases and the dates work items are due. Your choice is remembered in this browser.",
      },
      {
        kind: "improvement",
        text: "Sprints, Program Increments and work items appear only from projects you can read. Each overlay item links to its own page, and carries an icon and a spoken label as well as a colour.",
      },
      {
        kind: "fix",
        text: "The Day and Week views of the program calendar now show every all-day item on a day. Only the first three were shown before.",
      },
    ],
  },
  {
    version: "2.557.1",
    date: "2026-11-13",
    title: "Action restrictions hold for admins in more places",
    highlights: [
      {
        kind: "fix",
        text: "A restriction with no conditions now also holds against an organization admin in three more places. Under a restriction on sharing filters with the whole organization, an admin can no longer edit, delete or take over other people's saved filters, or open their private ones. Under a restriction on approving time, an admin can no longer edit or remove other people's time entries. Under a restriction on deleting work, an admin can no longer have Cosmo delete other people's comments, which the comment's own delete button already refused. Admins keep their own filters, time and comments, and the owner's own sign-in can still do all of this.",
      },
    ],
  },
  {
    version: "2.557.0",
    date: "2026-11-13",
    title: "Every member can create their own API keys",
    highlights: [
      {
        kind: "feature",
        text: "You can now create your own API keys under Settings → API keys, whatever your role, unless you are a guest. A key acts as you: it can only do what you can do, and only what its scopes allow. Scopes your role can't use are greyed out, with the reason. A key must expire within 366 days unless an admin makes it. You can have up to 20 working keys at a time.",
      },
      {
        kind: "feature",
        text: "Admins see every key in the organization and who made it, and can revoke any of them. A new switch in Security settings, \"Members can create their own API keys\", lets an admin turn this off. While it is off, only admins can create keys, and keys other members made stop working until it is turned back on.",
      },
      {
        kind: "improvement",
        text: "A key now stops working as soon as the person who made it can no longer have keys, for example when they become a guest. The key list marks such a key as not active and says why, instead of showing an expiry date it will never reach. Creating and revoking keys is recorded in the audit log.",
      },
      {
        kind: "improvement",
        text: "Removing someone from the organization deletes their API keys, and adding them back deletes any keys left from before, so old keys never return. Turning on Require MFA revokes the keys of everyone who can't manage keys, and tells you how many. A key that never expires, made by someone who later loses the right to manage keys, stops working 366 days after it was made, and the key list shows that date.",
      },
      {
        kind: "improvement",
        text: "When an organization requires single sign-on, a member's API key works only if they made it while signed in through that sign-on. Keys made any other way, including ones made before the requirement, stop working while it is on and work again if it is turned off. Admins' keys keep working, as before.",
      },
      {
        kind: "fix",
        text: "A few API endpoints ask a key for a different permission than a browser session. They now also check that the key's owner has the session's permission, so a key can never read something its owner can't, such as project KPIs. The time:write scope is offered only to people who can log time.",
      },
      {
        kind: "fix",
        text: "When the server is too busy to start or finish a database transaction in time, the API now answers 503 \"Server busy\" with a Retry-After header, instead of a generic error. Other transaction errors are still reported as server errors.",
      },
    ],
  },
  {
    version: "2.556.2",
    date: "2026-11-13",
    title: "Action restrictions hold for organization admins",
    highlights: [
      {
        kind: "fix",
        text: "An organization admin's role no longer gets around a restriction with no conditions. Under one, an admin, or an API key made by an owner or an admin, can no longer rename or manage a project, or create a board, just by being an admin. The owner's own sign-in still can, so an owner can always undo a restriction.",
      },
    ],
  },
  {
    version: "2.556.1",
    date: "2026-11-13",
    title: "Cosmo's bulk changes report items in the order you gave them",
    highlights: [
      {
        kind: "fix",
        text: "When Cosmo changes several work items at once and skips some, it now lists the skipped items in the order you named them, each once, instead of in whatever order the database returned them.",
      },
    ],
  },
  {
    version: "2.556.0",
    date: "2026-11-13",
    title: "Search finds labels and custom fields, and objectives get due dates and dependencies",
    highlights: [
      {
        kind: "feature",
        text: "The search box (⌘K) now finds a work item by a label it carries, or by text, a link, an email or a choice in one of its custom fields, not only by its title or number. Each of these results says what matched, such as \"Label: Security\". It finds only items you could already open, and searches a project's own fields only if you can see that project. It looks at labels and fields once you've typed three characters, and only where the organization has the query language switched on. If that part of a search runs slow, you still get the title matches.",
      },
      {
        kind: "feature",
        text: "You can set an objective's due date when you add it or in Edit. Once its due day has passed, an objective that isn't completed or cancelled shows as Overdue.",
      },
      {
        kind: "feature",
        text: "An objective can depend on other objectives, in its own project or another project you can see. Choose Dependencies from its menu. Its card lists what it depends on and how each one is doing. An objective can't depend on itself, and a dependency that would create a loop is refused. Cosmo can add and remove dependencies too, and lists them with each objective.",
      },
      {
        kind: "fix",
        text: "On the OKR board, the selected view tab is readable in dark mode, the progress figure on each objective is easier to read, and its expand and menu buttons are named for screen readers. An objective is no longer counted as behind on its due day itself.",
      },
    ],
  },
  {
    version: "2.553.1",
    date: "2026-11-13",
    title: "Tighter API keys, outbound connections, sessions and webhooks",
    highlights: [
      {
        kind: "feature",
        text: "Security settings can now set a maximum session age, an idle timeout, how many sessions each person may have, and action restrictions. Each is off when set to 0. A restriction with no conditions removes that permission everywhere: for every API key, and for every member except the owner. A restriction with conditions applies where Cosmos checks the specific item.",
      },
      {
        kind: "fix",
        text: "Jira sites, OpenAI-compatible model endpoints and MCP servers can't point at link-local or cloud metadata addresses, redirects aren't followed, and a failed request shows only its status. A private network address works only inside ranges the person who runs your Cosmos instance allows.",
      },
      {
        kind: "improvement",
        text: "A webhook now acts for the person who created it. It sends an event only if they can read its project, and nothing once they leave the organization; the webhooks page shows whose access it carries, or why it sends nothing. Changing a webhook's URL or events, or turning it back on, makes it act for you. Reading the delivery log also needs permission to read work items.",
      },
      {
        kind: "fix",
        text: "API keys can no longer change personal settings such as the Outlook connection or preferences. A webhook's signing secret is shown only once, when it is created, and MCP server details never include stored secrets.",
      },
      {
        kind: "improvement",
        text: "Finance, payroll, vendor, time-off, e-signature and organization settings changes are now in the audit log. Entries name what changed, never amounts.",
      },
    ],
  },
  {
    version: "2.553.0",
    date: "2026-11-13",
    title: "Cosmo can work with boards, saved views, people, retrospectives and bulk changes",
    highlights: [
      {
        kind: "feature",
        text: "Ask Cosmo to make a board from a query, rename it, change its columns or delete it. The same people who can do this on the Boards page can do it through Cosmo, and nobody else. That includes a dashboard you made yourself, which you can rename or delete without managing the project.",
      },
      {
        kind: "feature",
        text: "Cosmo can list your saved views, save a new one from a query, change it, share it with your project or team, and delete it. A view Cosmo saves is always private at first: sharing it is a separate step that asks you before it happens.",
      },
      {
        kind: "feature",
        text: "Ask Cosmo about a teammate: their role, the projects and teams they are on, and the open work assigned to them, limited to projects you can see. If you may manage a project or team, Cosmo can add people to it or take them off.",
      },
      {
        kind: "feature",
        text: "Cosmo can run a sprint retrospective: read it, open and close it, add, edit and delete notes and action items, and turn an action item into a work item.",
      },
      {
        kind: "feature",
        text: "Cosmo can change up to 100 work items at once: move them into or out of a sprint, or change their status, priority, assignee or labels. Before it changes anything it tells you how many items will change and what will change, and waits for your yes. Items you may not change are skipped, and Cosmo tells you which and why.",
      },
      {
        kind: "improvement",
        text: "Cosmo now always asks before it deletes something, adds someone to a project or team or takes them off, shares a saved view, closes a retrospective, or changes many items at once, and this no longer depends on Cosmo remembering to ask. It shows you what will change, and makes the change only after you answer yes in your next message, within five minutes. If what it would change has moved on in the meantime, it shows you again. The assistant bot in chat channels, which can't wait for an answer, no longer does these things at all.",
      },
      {
        kind: "fix",
        text: "A board shared with one team, or on a project limited to its team, could be renamed or deleted by someone who could not open it. These changes are now refused, as opening it already was. The same now holds for a team board's retrospective notes, action items and closing.",
      },
      {
        kind: "fix",
        text: "An API key limited to some projects could change boards in other projects. It no longer can.",
      },
      {
        kind: "fix",
        text: "A project's only manager could be removed from the project, or changed to an ordinary role, leaving nobody to manage it. Both are now refused with a message saying to make someone else a manager first.",
      },
      {
        kind: "fix",
        text: "Cosmo now receives the list of your organization's projects at the start of each chat, so it can find a project by its key without searching. A mistake meant the list was never sent.",
      },
    ],
  },
  {
                version: "2.552.6",
                date: "2026-11-13",
                title: "Your account is tied to the sign-in you use, and single sign-on opens its own organization",
                highlights: [
                  {
                    kind: "fix",
                    text: "Google, Microsoft and your organization's single sign-on now recognize you by the account you signed in with, not by your email address. The first time you sign in after this update, your account is found by its verified email address. After that, only that same Google or Microsoft account signs you in, even if its email address changes.",
                  },
                  {
                    kind: "fix",
                    text: "A sign-in through an organization's single sign-on now opens that organization only. Your other organizations ask you to sign in another way.",
                  },
                  {
                    kind: "fix",
                    text: "An organization that requires single sign-on no longer stops you signing in with Google, Microsoft or a password. Those sign-ins open your other organizations, and that organization asks for single sign-on.",
                  },
                  {
                    kind: "fix",
                    text: "Single sign-on finds an existing account only when its organization already has you as a member or has invited you, and only for a verified address in the organization's domains. Otherwise it asks an administrator to invite you.",
                  },
                  {
                    kind: "feature",
                    text: "Profile now has Sign-in methods, where you can connect Google or Microsoft to your account. If Microsoft sign-in can't find your account by email, sign in another way and connect Microsoft there. If you signed in before this update, sign out and sign in again first.",
                  },
                  {
                    kind: "fix",
                    text: "A first password can be added only from a recent Google or Microsoft sign-in, never through single sign-on, and an account made by single sign-on can't have one.",
                  },
                  {
                    kind: "improvement",
                    text: "Platform admins: sign in again after this update to reach the admin pages. Admin access needs a Google, Microsoft or password sign-in that vouches for your address. Sign-in providers explains the Microsoft setup, and lists accounts made by single sign-on so you can clear that mark when someone made their account themselves.",
                  },
                ],
              },
  {
    version: "2.552.5",
    date: "2026-11-13",
    title: "Turning on automated delivery is the instance operator's call",
    highlights: [
      {
        kind: "fix",
        text: "Turning on autonomous delivery or auto-triage for an organization, adding a project to either, or raising parallel builds now needs the instance operator (the person who runs this Cosmos installation) as well as organization-admin permission. Builds run on the installation's shared workers, so that choice belongs to the operator. Organization admins can still turn either one off, remove projects, run fewer parallel builds, and change notifications and the intake policy. On Settings, Feedback Automation, controls you can't use are disabled with a note that says why. Every change to these switches, project lists and parallel builds is recorded in the audit log, and so is every refused attempt. Organizations that already have them on stay on.",
      },
      {
        kind: "fix",
        text: "Saving the sidebar layout, the calendar feed switch or the organization logo no longer puts back other organization settings that someone changed while the save was in progress.",
      },
    ],
  },
  {
    version: "2.552.4",
    date: "2026-11-13",
    title: "Contract money needs finance access everywhere, and nobody approves their own expenses",
    highlights: [
      {
        kind: "fix",
        text: "CLIN ceilings and burn, change request cost impact and contract values are now shown only to people with finance access to the project. A contract with no project needs organization-wide finance access. Everyone else still sees the rest of each record, with \"Restricted\" where the money was. The rule covers the program registers, the Contracts page, a partner's and a product's contracts, the contract PDF, the Excel export, the SharePoint mirror and Cosmo's answers. Editing a contract whose value you can't see keeps the value. CLIN burn also loads again on projects that have expenses.",
      },
      {
        kind: "fix",
        text: "If you have a supervisor, you can no longer approve your own time entries or expenses, or change or delete your own expense after it has been submitted; someone else has to. Approving expenses in bulk skips your own and tells you which ones it skipped. This is the rule timesheets and leave already followed. You also can't change your own supervisors any more; another employee admin can, and the change is audited.",
      },
      {
        kind: "fix",
        text: "An API key limited to certain projects now reads time on those projects only, including the yearly timesheet view. An expense's CLIN must belong to this organization and to the expense's project. The organization export no longer includes other people's private notes, carries only the contracts your contract list shows, and leaves out pay rates, revenue, expenses and contract values for anyone without finance access. It lists each member's permissions by name, leaves out sign-in and connection details, stops with a clear error if any part can't be read, and every export is recorded in the audit log. The JSON import now creates every record as you, at the start of its approval workflow, and records each import in the audit log.",
      },
    ],
  },
  {
    version: "2.552.3",
    date: "2026-11-12",
    title: "Search, chat and live updates show only what you can see",
    highlights: [
      {
        kind: "fix",
        text: "Live updates on boards and lists now reach only people who can read that project, and no longer carry item titles. Someone removed from a private channel stops receiving its messages at once, and PI planning updates go only to people who can open PI planning. A live connection now ends when you sign out, your session times out, your organization starts requiring MFA you haven't completed, or its IP allowlist no longer includes your address. API keys can no longer open one.",
      },
      {
        kind: "fix",
        text: "Search, @-mention suggestions, mention links and \"Mentioned in\" now show only what you can open. Team-only projects, restricted files, private channels and direct messages stay hidden from people outside them.",
      },
      {
        kind: "fix",
        text: "Reading chat now needs the Chat permission, as posting already did. Roles without it (Viewer, Guest, Billing admin) and API keys no longer read channels, search messages or see who is online. Those roles no longer see a Chat tab in the side drawer, and a refused chat says \"You don't have access to chat\" instead of a connection error.",
      },
      {
        kind: "fix",
        text: "Teams channel notifications and the daily Teams digest now skip team-only and classified projects, and notifications leave out titles that carry a marking. They never quote a private channel or direct message.",
      },
      {
        kind: "fix",
        text: "Member lists, sprint capacity, people suggestions and people named in queries and saved filters show email addresses to an API key only with the members:read scope, and only then can a key find a person by email. A key limited to some projects now sees only the people on those projects. The organization export now includes only the account fields it needs.",
      },
    ],
  },
  {
    version: "2.552.2",
    date: "2026-11-13",
    title: "Every API endpoint checks who is asking first, and the IP allowlist can't lock you out",
    highlights: [
      {
        kind: "fix",
        text: "Every API endpoint now refuses a request it can't identify before doing anything else. A few used to check the request's details first and answer with an error describing them, and two answered without asking at all. A request carrying a Cosmos token is judged by that token alone, even when the browser also sends a session cookie, and a malformed token is refused outright.",
      },
      {
        kind: "fix",
        text: "The IP allowlist (Settings → Security) now reads a visitor's address only from what your own proxy writes, so a request can't claim an allowed address, and it now applies to API keys on every endpoint. If another proxy sits in front of the bundled one, set TRUSTED_CLIENT_IP_HEADER or TRUSTED_PROXY_HOPS (see .env.example) before turning the allowlist on.",
      },
      {
        kind: "fix",
        text: "Settings → Security shows the address Cosmos sees you at, and refuses an allowlist change that would lock you out, such as turning it on, adding a range or removing one, when the result no longer includes your address. A range typed in IPv6 form for IPv4 addresses (::ffff:10.0.0.0/120) is now saved as the IPv4 range it means (10.0.0.0/24).",
      },
      {
        kind: "fix",
        text: "Requests for an account from the sign-in page now reach your admins. Before this, they were lost. If a request can't be sent, the page now says so instead of showing it as sent. The sign-in page also shows your organization's name, tagline and colour scheme to visitors who aren't signed in.",
      },
    ],
  },
  {
    version: "2.552.1",
    date: "2026-11-13",
    title: "Links between records stay inside your organization",
    highlights: [
      {
        kind: "fix",
        text: "When you save something that points at another record, such as a vendor's partner, a work item's sprint or parent, a bill's vendor, an expense's CLIN or a meeting's sprint, Cosmos now checks that the record is in your organization, and in the same project when it belongs to one. A link to a record you can't reach is refused with a clear message instead of being saved.",
      },
      {
        kind: "fix",
        text: "Editing a project's settings, importing into a project, changing someone's project role, and deleting or editing work items in bulk now need the same permission as the single action. Project role changes are recorded in the audit log, and API keys can no longer change roles.",
      },
      {
        kind: "fix",
        text: "Board columns, dashboard widgets and sprint ceremonies now follow project visibility, so a board in a project hidden from you can't be opened or changed by its address.",
      },
      {
        kind: "fix",
        text: "The owner of a goal, milestone or CRM contact, and the person time off is filed for, must now be a current member of your organization. Filing time off for someone else is recorded in the audit log. Completing a sprint moves its unfinished items only into another sprint of the same project.",
      },
    ],
  },
  {
    version: "2.552.0",
    date: "2026-11-13",
    title: "Every dashboard widget works, and members can lay out their own dashboards",
    highlights: [
      {
        kind: "feature",
        text: "All of the widgets in the dashboard builder now show real data. Seventeen that used to say \"not available\" now work: Area Chart, Pie Chart, Grouped List, Gauge, Calendar, Timeline, Gantt, Deadline List, Checklist, Link List, Activity Feed, Quick Action, and the Burndown, Velocity, RFI Tracker, Submittal Log and Incident Summary widgets for their sectors. Each one shows only the work items, sprints and people the dashboard itself shows you, and follows the dashboard's filter bar.",
      },
      {
        kind: "feature",
        text: "Members can now build their own dashboards. If you create a dashboard, you can rename it, change its layout and delete it, even if you do not manage the project's boards. Other people's dashboards stay as their owners and the project's managers set them.",
      },
      {
        kind: "feature",
        text: "Anyone who can see a dashboard can now arrange their own copy of its layout. Open the tab's menu and choose \"Edit my layout\". Only you see your arrangement, and \"Use the shared layout\" on the dashboard takes you back to the one everyone else sees.",
      },
      {
        kind: "improvement",
        text: "Seven widgets that could never show real data were removed from the builder: Embed, Filter, SLA Gauge, Production Output, Gradebook, Run of Show and Utilization Gauge. A dashboard that already has one shows why it was removed, so you can take it off the layout.",
      },
      {
        kind: "improvement",
        text: "The widget settings panel no longer shows the Data Source and Color options, which did nothing. It now has the options each widget really uses, such as what a Pie Chart or Grouped List groups by, which share a Gauge shows, how many days an Area Chart covers, and what a Quick Action button says.",
      },
      {
        kind: "improvement",
        text: "Dashboards now fit the width of your screen. Before, every dashboard and the layout builder drew at one fixed width, so on a laptop with the sidebar open the right-hand column ran off the edge. The Table widget also shows due dates as days (\"Nov 13\") instead of a raw timestamp.",
      },
      {
        kind: "improvement",
        text: "The Link List widget only opens links to pages in Cosmos and http or https links to other sites, which open in a new tab. A link the app could be tricked into treating as its own, or a javascript: or data: link, is not shown and cannot be saved. The links field in the builder says which line is wrong and why before you save.",
      },
    ],
  },
  {
    version: "2.551.0",
    date: "2026-11-12",
    title: "Teams meetings with a join link for everyone",
    highlights: [
      {
        kind: "feature",
        text: "A meeting can now be a Teams meeting. Turn on Teams meeting when you schedule it, or on the meeting's page. It's off unless you turn it on, and it needs your Outlook Calendar connected. The Teams meeting is made in your Outlook, and everyone who can see the meeting gets a Join Teams meeting link on its page and in the meetings list. Edits keep the same link. Turning it off deletes the Teams meeting, so Cosmos asks first. If Microsoft makes the event without a Teams meeting, the meeting still saves and its page says there is no join link.",
      },
      {
        kind: "feature",
        text: "A Teams meeting ends, and its link goes, when its host disconnects Outlook Calendar or leaves the organization, or when the meeting becomes classified. While someone else hosts a meeting's Teams link, you can't turn on Outlook invitations for it, and Cosmos tells you who to ask.",
      },
      {
        kind: "fix",
        text: "Who can see a meeting is now decided the same way everywhere: the meetings list, the meeting's page, its attendees, its Teams link, its invitations, Cosmo and your calendar feed. A meeting you can't see answers as if it doesn't exist.",
      },
    ],
  },
  {
    version: "2.550.2",
    date: "2026-11-12",
    title: "Restricted files, contracts and project pages follow the same read rules as their APIs",
    highlights: [
      {
        kind: "fix",
        text: "A restricted file is shown only to its uploader, the people it is shared with and organization admins. That now holds in the Files lists, search, @-mentions, the query language's attachment filter, downloads, links, conversions and proposals, a work item's attachments and the assistant's file list. A file shared with you opens and downloads from every link to it. Your organization's deny rules and an API key's scopes and project limit still apply.",
      },
      {
        kind: "fix",
        text: "Contracts need CRM read access on the contract's project, including your organization's allow and deny rules: the contract list, a contract, its PDF and signature status, and the contracts shown on a partner or product.",
      },
      {
        kind: "fix",
        text: "Every page inside a project checks access itself. The program calendar needs Analytics access and shows deliverables only from projects you can analyse. The schedule and deliverables pages list Program Increments and sprints only with sprint access, and the vendors page lists partners only with CRM access. Program Management, project analytics and sprint velocity follow your organization's allow and deny rules.",
      },
      {
        kind: "fix",
        text: "The Org page shows pending invitations and work roles only to people who manage members. Project settings and import list only the boards you can see. Saved reports and the template editor show a no-access message to people without their permission.",
      },
      {
        kind: "fix",
        text: "An API key created by an organization owner or admin is held to its own scopes and project limit. Closing a phase or deliverable that needs a supporting file counts only files you can open.",
      },
    ],
  },
  {
    version: "2.550.1",
    date: "2026-11-12",
    title: "Safer roles, sign-ins and uploaded files",
    highlights: [
      {
        kind: "fix",
        text: "Only an owner can make someone an owner, and nobody can give a role with more access than their own. This holds when adding a member, inviting, re-sending an invitation, approving an account request or changing a role. In the same way, nobody can change or remove a member, an invitation or a work role whose access is beyond their own, counting the work roles a member holds, and the Org page now says why when that is refused.",
      },
      {
        kind: "fix",
        text: "Changing or resetting your password, or turning off two-factor, now signs you out on your other devices. Setting a first password on an account that signs in with Google or SSO needs a sign-in in the last 10 minutes, and Account security now says why a change was refused.",
      },
      {
        kind: "fix",
        text: "Session lists no longer include sign-in tokens. On the Security page, active sessions and SCIM tokens show only to people who can manage them, and a SCIM token's last-used time now shows. Signing someone else out is limited the same way as changing their role: only people whose access is within your own. Signing out someone who has left the organization ends their session here only, not in their other organizations.",
      },
      {
        kind: "fix",
        text: "Organization logos must be PNG, JPEG or WebP. SVG logos uploaded earlier still display. Logos, and library files that can contain script such as HTML and SVG, now open sandboxed, so they can't run script or load anything from another site.",
      },
      {
        kind: "fix",
        text: "A file named \u201c.\u201d or \u201c..\u201d now uploads to the library, chat or feedback instead of failing.",
      },
      {
        kind: "improvement",
        text: "The organization update API no longer accepts a settings object. Each settings section has its own endpoint.",
      },
    ],
  },
  {
    version: "2.550.0",
    date: "2026-11-12",
    title: "Assignments and mentions in Slack",
    highlights: [
      {
        kind: "feature",
        text: "An admin can connect your organization's Slack workspace (Settings, Integrations, Slack notifications). Then, when you're assigned an item or @mentioned in a comment, Cosmos sends you a direct message in Slack with the item's key and a link. You're linked by your confirmed email address, and on Settings, Profile you choose what comes to Slack, or unlink. A Slack workspace connects to one organization.",
      },
      {
        kind: "fix",
        text: "Work item and program-management notifications reach only people who can read that item, on every channel.",
      },
    ],
  },
  {
    version: "2.549.0",
    date: "2026-11-12",
    title: "Team filters include your team's untagged work, and you can search for your @mentions",
    highlights: [
      {
        kind: "fix",
        text: "With the query language on, filtering by a team now shows the team's whole workload: items tagged with the team, plus items with no team that are assigned to someone on it, as the classic filter bar and the team swimlanes already did. It used to show only the tagged items. Dashboard charts grouped or filtered by team count the same way, so a team's bar matches what clicking it shows. An item tagged with a different team still belongs to that team, whoever it is assigned to, and \"team IS EMPTY\" now means work that no team claims.",
      },
      {
        kind: "feature",
        text: "New query field: mentions. \"mentions = me\" finds items that @mention you in their description or in a comment you can read. Name someone else instead of me, or list several people with \"mentions IN (…)\", to find their mentions. Internal, deleted and hidden comments never count.",
      },
      {
        kind: "fix",
        text: "A Program Increment can no longer be placed inside another Program Increment, or inside any other interval. Creating or moving one that way is refused with a message that says why, from the API, from Cosmo and from a spreadsheet import, where the import preview already flags the row before you commit. If older data already has a Program Increment inside another one, both the query language and the classic filter bar now treat it as a Program Increment of its own, so the two give the same answer.",
      },
      {
        kind: "fix",
        text: "Comment text search only matches comments you can read. This covers \"comment ~\", \"text ~\" and the search box.",
      },
    ],
  },
  {
    version: "2.548.1",
    date: "2026-11-12",
    title: "Typing a comment stays fast on long threads",
    highlights: [
      {
        kind: "fix",
        text: "Typing a comment on a work item no longer redraws every comment above it on each keystroke, so the box keeps up with you on items with long discussions. A comment you leave unsent is still there when you reopen the same item or come back from the Activity tab.",
      },
      {
        kind: "fix",
        text: "Screen readers now name a board card by what it shows: its key, title, type, points and assignee. On the Work Items list, the status, priority and assignee buttons now read out the current value as well as the action, for example \"To Do, change status\". Both used to be named by a label that left out what was on screen, which breaks voice control and is a WCAG 2.5.3 failure.",
      },
    ],
  },
  {
    version: "2.548.0",
    date: "2026-11-12",
    title: "Chat opens beside your page, from every link",
    highlights: [
      {
        kind: "improvement",
        text: "Chat now lives in one place, the chat panel on the right. Clicking a chat notification, or a chat message listed under \"Mentioned in\", opens the panel on that conversation beside the page you are on. It used to leave your page for a separate chat page.",
      },
      {
        kind: "improvement",
        text: "Starting a direct message, opening a search result, using /dm, and leaving or archiving a channel all happen inside the chat panel too, so the page behind it stays where you were.",
      },
      {
        kind: "improvement",
        text: "Old chat links and bookmarks still work. They take you back to the page you came from, or to your organization's home, with the chat panel open on the same conversation.",
      },
    ],
  },
  {
    version: "2.547.7",
    date: "2026-11-12",
    title: "Key results measured by linked work read complete when the work is done",
    highlights: [
      {
        kind: "fix",
        text: "A key result measured by linked work items now uses the number of linked items as its target, unless you set a target yourself. Three linked items, all done, read 3 / 3 and 100% instead of 3 / 100. The OKR page, objective and goal progress, the PI objectives dashboard widget and Cosmo now show the same number. The key result's edit dialog says when the target comes from the linked items, and typing a number sets your own.",
      },
      {
        kind: "fix",
        text: "When nothing was touched recently, the Overview's Recent projects card now says it is showing the organization’s active projects. It used to say “project’s”.",
      },
      {
        kind: "fix",
        text: "Importing deliverables now reads a status written with a Program Increment after it, such as “Proposed · PI-3”. The status maps to Not started, and the deliverable goes into that Program Increment when the project has one by that name. It used to import with a blank status.",
      },
      {
        kind: "fix",
        text: "The API's /developers link no longer leads to a missing page. It now explains how to authenticate, links to the API keys page of each organization you belong to, and lists every API error code. Each error the API returns links to its code there.",
      },
    ],
  },
  {
    version: "2.547.6",
    date: "2026-11-12",
    title: "Program Management no longer jumps wider as it loads",
    highlights: [
      {
        kind: "fix",
        text: "When Program Management shows your existing PM dashboard, the page now loads at the full width the dashboard uses. It used to load in a narrower column and jump wider when the dashboard arrived. While it loads, the page now shows the shape of the dashboard rather than a project picker and panels that never appear.",
      },
      {
        kind: "fix",
        text: "On a phone, Program Management no longer shifts sideways when it finishes loading.",
      },
    ],
  },
  {
    version: "2.547.5",
    date: "2026-11-12",
    title: "The organization details endpoint now checks who is asking",
    highlights: [
      {
        kind: "fix",
        text: "For API clients: GET /api/v1/orgs/{orgId} now requires a signed-in session or a valid API key from that organization, like every other organization endpoint. It returns only the projects you can see, includes member email addresses only for browser sessions and API keys with members:read, and includes the organization's settings only for people who can change them.",
      },
    ],
  },
  {
    version: "2.547.4",
    date: "2026-11-12",
    title: "Choosing a Program Increment on a sprint board shows all of its work",
    highlights: [
      {
        kind: "fix",
        text: "With the query language on, clicking a Program Increment's name in a sprint board's sprint row now shows the work in each of its sprints as well as the work planned straight into the Program Increment. It used to show only the work planned straight into it, so the Program Increment and its own sprints had no cards in common. The line under the query bar now reads pi = \"…\" for a Program Increment. Choosing a sprint works as before.",
      },
    ],
  },
  {
    version: "2.547.3",
    date: "2026-11-12",
    title: "Work Items uses the whole window",
    highlights: [
      {
        kind: "fix",
        text: "The Work Items table now spreads across a wide window instead of sitting in a narrow column, so it no longer scrolls sideways while space beside it goes unused.",
      },
      {
        kind: "improvement",
        text: "The query syntax help wraps at a comfortable reading width, however wide the page is.",
      },
    ],
  },
  {
    version: "2.547.2",
    date: "2026-11-12",
    title: "Comment links no longer multiply while you type",
    highlights: [
      {
        kind: "fix",
        text: "Typing a new comment no longer makes an earlier comment's links or @mentions repeat. When two lines of a comment started the same way, such as both with a link, each keystroke in the comment box added another copy of that link to the comment above. Comments now show each link and mention once, however much you type.",
      },
    ],
  },
  {
    version: "2.547.1",
    date: "2026-11-12",
    title: "The MCP setup example runs the server that comes with Cosmos",
    highlights: [
      {
        kind: "fix",
        text: "The MCP example under Settings → API keys now runs the small ingest server in the Cosmos repository, with Node. It used to tell your MCP client to install a package from npm. That package is not ours, and the example gave it your API key. If you set up the old example, revoke that key and mint a new one. The example also now sets the project id the server needs.",
      },
    ],
  },
  {
    version: "2.547.0",
    date: "2026-11-11",
    title: "An old Cosmos address now takes you to the current one",
    highlights: [
      {
        kind: "feature",
        text: "When your Cosmos is reachable at an old address and a new one, an administrator can name the new one, and opening a page at the old address takes you to the same page at the new one. You sign in there once. Links, bookmarks and integrations that use the old address keep working.",
      },
    ],
  },
  {
    version: "2.546.1",
    date: "2026-11-11",
    title: "Program Management no longer loops on sign-in at an older address",
    highlights: [
      {
        kind: "fix",
        text: "When Cosmos is reachable at more than one address, Program Management now opens at the one where the dashboard stays signed in. At the other address the dashboard asked you to sign in again after every sign-in, however often you did.",
      },
    ],
  },
  {
    version: "2.546.0",
    date: "2026-11-11",
    title: "Signing in to the PM dashboard takes one click",
    highlights: [
      {
        kind: "improvement",
        text: "When the dashboard in Program Management asks you to sign in, its own Sign in button now opens Microsoft’s sign-in window for you. Come back to Cosmos when you’re done, or close that window, and the dashboard reloads signed in.",
      },
      {
        kind: "fix",
        text: "Program Management no longer shows a Sign in button beside a dashboard you’re already signed in to. Sign in appears only when the dashboard can’t be shown.",
      },
      {
        kind: "feature",
        text: "An administrator can send that sign-in window straight to the dashboard’s sign-in start, so people already signed in to Microsoft don’t see the dashboard’s own sign-in page at all.",
      },
    ],
  },
  {
    version: "2.545.0",
    date: "2026-11-11",
    title: "Program Management can show your existing PM dashboard",
    highlights: [
      {
        kind: "feature",
        text: "An administrator can set Program Management to show an existing program-management dashboard inside Cosmos, in place of the built-in page, while that page is still being built. The same people can open it as before. If the dashboard asks you to sign in, Sign in opens Microsoft’s sign-in in its own window, because Microsoft won’t show its sign-in inside another site, and the dashboard loads when you close that window. Open in new tab is always there too.",
      },
    ],
  },
  {
      version: "2.544.8",
      date: "2026-11-11",
      title: "Deleting an invitation in Outlook stops it, and all-day edits are put back",
      highlights: [
        {
          kind: "fix",
          text: "If an organizer deleted a meeting\u2019s invitation in Outlook, Outlook told the attendees it was cancelled, and then Cosmos invited them all again. Deleting it in Outlook now stops the invitations, as Stop does, even when the meeting changes in Cosmos before Outlook reports the delete, and deleting the whole Cosmos calendar in Outlook does the same for the invitations in it. The meeting says the organizer deleted it in Outlook, and the attendees get their own copies back.",
        },
        {
          kind: "fix",
          text: "Making a meeting all-day in Outlook left Outlook and Cosmos showing different times, with nothing to say so. Cosmos meetings have a time, so the edit is now refused like any other Outlook edit Cosmos doesn\u2019t take: the meeting\u2019s time goes back into Outlook, and the audit log records the refused edit.",
        },
        {
          kind: "fix",
          text: "A meeting someone deleted from their Outlook calendar a second time, after it had come back with a change, was put back again. A deleted copy now stays deleted until the meeting next changes, every time.",
        },
      ],
    },
  {
      version: "2.544.7",
      date: "2026-11-10",
      title: "Outlook invitations say when nobody has been invited yet",
      highlights: [
        {
          kind: "fix",
          text: "When Outlook refused a meeting\u2019s invitation, Cosmos still showed the invitations as on and confirmed they were sent, though no attendee had received one. The meeting now says plainly that nobody has been invited yet. The organizer is told Cosmos keeps trying and to reconnect Outlook if it doesn\u2019t clear; everyone else is told it is waiting on the organizer\u2019s Outlook. Turning invitations on now confirms they were sent only once Outlook accepts them.",
        },
        {
          kind: "fix",
          text: "An invitation Outlook refused is now tried again on every sync even when its organizer isn\u2019t one of the attendees, and editing the event in Outlook no longer makes Cosmos treat it as sent. Stopping invitations while the organizer had to reconnect Outlook is no longer undone if they edit the event in Outlook first: the cancellation goes out once they reconnect.",
        },
        {
          kind: "fix",
          text: "If an organizer stopped invitations while Outlook needed reconnecting, then deleted the event in Outlook themselves, Cosmos sent the invitation again once they reconnected. Deleting it now counts as the cancellation, and the invitations stay off. An invitation whose title was changed in Outlook to one with a classification marking is now cancelled at once, with its details removed first. Before, Cosmos turned the invitations off without cancelling, so the attendees kept the event, and the meeting said they had been sent a cancellation.",
        },
        {
          kind: "fix",
          text: "Someone who can edit a meeting but didn\u2019t organize it was told to reconnect their own Outlook when the invitations were waiting on the organizer\u2019s, both on the meeting and after stopping them. It now says they are waiting on the organizer, and they can still stop the invitations.",
        },
        {
          kind: "fix",
          text: "On a meeting\u2019s page, the back button now has a name screen readers announce, and the Delete button\u2019s text has enough contrast to read.",
        },
      ],
    },
  {
      version: "2.544.6",
      date: "2026-11-10",
      title: "Work items stuck under an old status spelling are back on their board",
      highlights: [
        {
          kind: "fix",
          text: "A few work items written before October\u2019s workflow update held the status \u201cin_progress\u201d, kept as a separate, archived status beside their project\u2019s own In Progress. A board shows an item only in the column for its status, and no column showed that one, so those items appeared on no board. They are now in their project\u2019s In Progress status, and the archived duplicate is gone. A project that still uses \u201cin_progress\u201d as a live status keeps it, unchanged, along with every board column, workflow, rule and saved view that names it. Each organisation\u2019s audit log records which items moved.",
        },
      ],
    },
  {
      version: "2.544.5",
      date: "2026-11-10",
      title: "Easier-to-read warnings on the Scrum board and the program calendar",
      highlights: [
        {
          kind: "fix",
          text: "On a Scrum board, the warning that you are looking at a past Program Increment is now dark enough to read comfortably in light mode, and the past increment’s own pill and “Past” tag are no longer faded. All three were below the contrast that accessibility guidelines ask of small text. A past increment is still easy to tell apart: it keeps its plain dashed outline and its “Past” tag.",
        },
        {
          kind: "fix",
          text: "On the program calendar, the “+N more” link on a busy day is now full-strength text, so it stays readable on today’s shaded column. In the event dialog, the Delete button and any error message now use a darker red that is readable in both light and dark mode.",
        },
        {
          kind: "fix",
          text: "The “Reviews & Demos” event category now uses a deeper teal for its text. The old teal fell below the contrast accessibility guidelines ask of small text when the event sat on today’s shaded column. Calendars that already have the category pick up the new colour automatically, unless someone has changed it.",
        },
        {
          kind: "fix",
          text: "The program calendar now shades today by your own date. It used to take the date from the server’s clock, so near midnight UTC it could shade the day before or after. Screen readers now also announce today’s date as the current date.",
        },
        {
          kind: "improvement",
          text: "The automated accessibility check that runs on every change now opens the program calendar, in light and dark mode, with every event category placed on today’s shaded column and with an event open for editing. It also opens a Scrum board whose Program Increment has ended. Those are the screens these problems were on, and the check had never looked at either.",
        },
      ],
    },
  {
      version: "2.544.4",
      date: "2026-11-10",
      title: "Foreman keeps its update status readable after a deploy",
      highlights: [
        {
          kind: "fix",
          text: "When a deploy restarted Foreman, the file that reports its update status was rewritten by the system account, and the next routine refresh could no longer replace it, so the update status shown to admins went stale until someone fixed the file by hand. The restart now hands the file back to the account that owns Foreman\u2019s checkout, and logs a warning if it cannot.",
        },
      ],
    },
  {
      version: "2.544.3",
      date: "2026-11-10",
      title: "Work items of deleted projects are cleaned up",
      highlights: [
        {
          kind: "fix",
          text: "Work items left behind by projects deleted before October\u2019s workflow update are now removed, together with their own activity and comments. Nothing could reach them \u2014 no page, board or report shows an item whose project is gone \u2014 and their presence was the one thing keeping the database from enforcing that every work item belongs to a real project with a real status. It now enforces both. A work item whose status had gone missing keeps it, as an archived status, rather than being lost. Each organisation\u2019s audit log records how many items were removed and which.",
        },
      ],
    },
  {
      version: "2.544.2",
      date: "2026-11-10",
      title: "Outlook calendar sync says when a meeting didn’t reach Outlook",
      highlights: [
        {
          kind: "fix",
          text: "Sync now no longer says “Outlook Calendar synced” when Microsoft refused part of the sync. Each meeting is written to Outlook on its own, so one refusal never stops the rest — but a refused write used to be dropped without a count or a log line, and the meeting was simply missing from Outlook. Sync now tells you how many calendar updates didn’t reach Outlook, its response carries the count and Microsoft’s reason, the server logs it with whose sync it was, and the scheduled sync counts them too. Nothing is given up: every later sync tries them again.",
        },
      ],
    },
  {
    version: "2.544.1",
    date: "2026-11-10",
    title: "A steadier webhook test",
    highlights: [
      {
        kind: "fix",
        text: "Nothing changes in how webhooks are sent. The automated test for the webhook sender ran it across the whole shared test database, so it could send another test\u2019s queued delivery and make that test fail at random. It now sends only its own, and a new test checks that the real sender still delivers for every organisation.",
      },
    ],
  },
  {
    version: "2.544.0",
    date: "2026-11-10",
    title: "Issues are now Work Items, and PM Dashboard becomes Program Management",
    highlights: [
      {
        kind: "improvement",
        text: "The Issues page is now called Work Items, and lives at /work-items. Everything underneath it already used that name \u2014 the records, the API and the import \u2014 so the page was the last thing still calling them issues. \u201CNew issue\u201D is now \u201CNew work item\u201D wherever it appears, on every board and in the command palette, and the same goes for the messages, dialogs and import fields that still said \u201Cissue\u201D. A CSV export now downloads as work-items-\u2026.csv rather than issues-\u2026.csv, and a spreadsheet whose headers use the new names (\u201CWork Item Type\u201D, \u201CExternal Key\u201D) still maps itself on import. Every link you have already shared, bookmarked or been notified about keeps working.",
      },
      {
        kind: "feature",
        text: "A new Program Management page gathers schedule, risk and delivery for the whole organisation in one place, with a dropdown to narrow it to a single project. It replaces the org-wide PM Dashboard, which now redirects here. The page is marked as under construction on purpose: the figures on it are live, but the registers behind them are still being folded into the same model as the rest of your work, so it will grow.",
      },
      {
        kind: "improvement",
        text: "Contract money on the Program Management page \u2014 CLIN burn and a change request\u2019s cost impact \u2014 now needs a finance permission of its own. Everyone who can read the page still sees how a programme is tracking, including how many days a change adds; what it costs is a separate question and is now a separate permission. Without it, the CLIN burn panel says so, rather than reading as though the contract had no CLINs.",
      },
      {
        kind: "improvement",
        text: "The PM Dashboard is no longer offered as a new board, as a project module, or by a project template, because the Program Management page replaces it; a project created from a template that listed it starts without it. Projects already using it keep it, along with all of its registers, and can still turn it off \u2014 nothing was removed.",
      },
    ],
  },
  {
    version: "2.543.0",
    date: "2026-11-10",
    title: "Import a program calendar from a spreadsheet",
    highlights: [
      {
        kind: "feature",
        text: "Program calendar events can be imported from a CSV, TSV or Excel file under Settings \u2192 Import, alongside the other record types. Columns are matched to fields automatically \u2014 a sheet that calls the column \u201cEvent\u201d and one that calls it \u201cTitle\u201d both land \u2014 and anything that cannot be matched is shown as ignored rather than quietly dropped.",
      },
      {
        kind: "feature",
        text: "Re-importing the same file updates the events it already created instead of duplicating them: an event is matched on its external id when the export carries one, otherwise on its title and start date.",
      },
      {
        kind: "improvement",
        text: "A category named in the sheet is matched to one of yours whatever its capitalisation, and created \u2014 in the calendar\u2019s own palette \u2014 when there is no such category yet. An owner that is not a team or a member, and a deliverable with no such title, are reported as warnings on the row rather than failing it.",
      },
      {
        kind: "improvement",
        text: "Importing a program calendar now asks for the same permissions as editing one by hand: permission to change the calendar in order to import events at all, and permission to manage organization settings in order to add a category the sheet names but the organization does not have yet. Without the second, a row naming an unknown category is reported instead of quietly creating one.",
      },
      {
        kind: "improvement",
        text: "Dates and times are read as the sheet writes them, in the event\u2019s own time zone \u2014 including a zone written as \u201cEastern (ET)\u201d \u2014 so an imported event falls on the day it says, whatever machine the import was run on. An end date is inclusive, as it reads.",
      },
    ],
  },
  {
    version: "2.542.0",
    date: "2026-11-10",
    title: "The program calendar\u2019s Owners, Categories and Filters menus open",
    highlights: [
      {
        kind: "fix",
        text: "The three menus that pick what the program calendar shows did not open at all. The buttons looked and behaved like buttons and nothing happened, so there was no way to narrow the calendar to a category or an owner.",
      },
      {
        kind: "fix",
        text: "The Day, Week and Month buttons are now announced with their proper names. They were lowercase text styled to look capitalised, so a screen reader read \u201cday\u201d while the screen said \u201cDay\u201d.",
      },
    ],
  },
  {
    version: "2.541.0",
    date: "2026-11-10",
    title: "A program calendar for events, engagements and milestones",
    highlights: [
      {
        kind: "feature",
        text: "A new Program Calendar under the PM Dashboard shows program events \u2014 reviews, boards, decision points and milestones \u2014 in month, week and day views. Turn it on per project under the project\u2019s features.",
      },
      {
        kind: "feature",
        text: "Events carry a category, an owner, a location, attendees, a recurrence, an optional deliverable, whether the customer attends, and notes. A multi-day event draws as a single continuous bar across the days it covers.",
      },
      {
        kind: "feature",
        text: "Categories and owners are overlays rather than a single choice: tick any combination to see them together, each showing how many events it holds. A category you have switched off still reports its count, so a quiet calendar is never mistaken for an empty one.",
      },
      {
        kind: "improvement",
        text: "A project\u2019s calendar is private to its members by default. A project manager can open it to the whole organization from the project\u2019s settings; events that belong to no project stay visible to everyone. An all-day event falls on its dates in every time zone.",
      },
    ],
  },
  {
    version: "2.540.0",
    date: "2026-11-10",
    title: "Keyboard and contrast fixes across boards and notifications",
    highlights: [
      {
        kind: "fix",
        text: "Selects on the Table board now show a visible focus ring. The three that edit a cell in place — priority, status and assignee — take focus the moment they open, so until now the keyboard was typing into a control with nothing on screen to show it.",
      },
      {
        kind: "fix",
        text: "The notifications bell now opens a labelled popover rather than a menu, so a screen reader announces what opened and the arrow keys behave as the contents expect.",
      },
      {
        kind: "fix",
        text: "Closing “New issue”, or a table row’s detail sheet, returns focus to whatever opened it instead of dropping it back to the top of the page.",
      },
      {
        kind: "fix",
        text: "The date filters on Issues show a visible focus ring, and integration status badges now meet contrast.",
      },
      {
        kind: "fix",
        text: "The Clinical and Field skins’ primary colour now meets AA contrast.",
      },
    ],
  },
  {
    version: "2.539.0",
    date: "2026-11-10",
    title: "An overdue due date is readable again",
    highlights: [
      {
        kind: "fix",
        text: "On a table board, a due date that has passed was drawn in a red too pale to read against the row \u2014 2.77:1, where the accessibility standard asks for 4.5:1. It now uses the same red the rest of the app uses for critical text, which is readable on both the light and the dark theme.",
      },
    ],
  },
  {
      version: "2.538.0",
      date: "2026-11-06",
      title: "Approved accounts respect the approved domains",
      highlights: [
        {
          kind: "fix",
          text: "Approving an account request now refuses an address outside the organization\u2019s approved email domains, as inviting someone directly always did. Whether requests are open to any address only governs who may ask \u2014 it never widens who may join.",
        },
        {
          kind: "fix",
          text: "Restricting requests to the approved domains while no domains are configured is now refused in both directions: it cannot be saved, and it is not honoured if it somehow exists. With no domains the restriction would have accepted every address while appearing to be locked down.",
        },
        {
          kind: "improvement",
          text: "A password-reset entry is recorded only for the organization the account actually belongs to. An address that has only been invited no longer leaves a reset record in that organization\u2019s audit log, and delivery error text is kept out of it.",
        },
      ],
    },
  {
          version: "2.537.0",
          date: "2026-11-06",
          title: "Front-door settings now ship with the release",
          highlights: [
            {
              kind: "fix",
              text: "The web server\u2019s own configuration now travels with each release instead of living on the server. It had been a file on the machine that nothing in the release process could update, so a change to it could pass every check, be released and be deployed while having no effect at all \u2014 which is exactly what happened to the compression change in 2.517.0, until it was applied by hand. The configuration is now built into a signed image alongside the application, so what runs is always what was released, and it rolls back with the release.",
            },
            {
              kind: "improvement",
              text: "An automated check fails the build if that configuration goes back to being read from the machine, because nothing else would notice: the application would run, every test would pass, and configuration changes would silently stop taking effect.",
            },
          ],
        },
  {
      version: "2.536.0",
      date: "2026-11-06",
      title: "Bills respect who can see a project",
      highlights: [
        {
          kind: "fix",
          text: "Bills belonging to a project with restricted access are now hidden from people outside that project\u2019s team, as that project\u2019s invoices and expenses already were. Previously anyone who could read finance saw every bill in the organization, whatever they could see of the project it belonged to.",
        },
        {
          kind: "fix",
          text: "Editing a bill on a restricted project, or linking a bill to an invoice on one, is now refused for anyone outside that team \u2014 answered the same way as a bill that does not exist, so it reveals nothing.",
        },
      ],
    },
  {
    version: "2.535.0",
    date: "2026-11-06",
    title: "Request an account, and approve it",
    highlights: [
      {
        kind: "feature",
        text: "Someone without an account can now ask an organization for one from the sign-in screen, instead of needing an administrator to invite them first. Administrators see the requests on the Org page and approve or decline each one. Nothing is created until someone approves: a request grants no access by itself.",
      },
      {
        kind: "feature",
        text: "Each approval chooses how that person will sign in \u2014 an invitation link for anyone using Google, Microsoft or single sign-on, or a temporary password for anyone who needs one. The choice is made per request, because the right answer differs per person.",
      },
      {
        kind: "improvement",
        text: "Requests are off until an organization turns them on, under Settings \u2192 Security. They can then be accepted from any address, or only from the organization\u2019s approved email domains. Every request and decision is recorded in the audit log, including who decided and when, and a declined request is kept rather than erased.",
      },
    ],
  },
  {
    version: "2.534.0",
    date: "2026-11-06",
    title: "Password resets you can actually account for",
    highlights: [
      {
        kind: "fix",
        text: "The \u201ccheck your email\u201d screen after a password reset now says that accounts signing in with Google, Microsoft or your organization\u2019s SSO have no password to reset. Those accounts never received a reset email and never could, so the old message was a dead end that read as a broken feature.",
      },
      {
        kind: "improvement",
        text: "Password resets are now recorded in the audit log \u2014 both the request and its completion, as separate entries. An administrator can see that a reset was asked for, whether an email was actually sent, and whether anyone used the link. Previously a reset that went missing left no trace at all, so there was no way to tell a delivered email from one that was never sent.",
      },
    ],
  },
  {
      version: "2.533.0",
      date: "2026-11-06",
      title: "A check that secrets never ride along in a listing",
      highlights: [
        {
          kind: "improvement",
          text: "Added an automated check that no read endpoint can return long-lived secret material \u2014 an API key hash, a calendar-feed token, an integration secret \u2014 alongside ordinary data. None did; the check is there so none starts to. Secrets of this kind are shown once when created and never again, and that is now enforced rather than relied upon.",
        },
      ],
    },
  {
      version: "2.532.0",
      date: "2026-11-06",
      title: "A file off-project can no longer be attached across projects",
      highlights: [
        {
          kind: "fix",
          text:
            "A file that did not belong to a project could be attached to a deliverable, phase or work item on any project in the organisation \u2014 including ones the person attaching it cannot open \u2014 and the attachment then appeared on that record. A file can now be attached only once it belongs to a project; detaching and renaming are unaffected.",
        },
      ],
    },
  {
      version: "2.531.0",
      date: "2026-11-06",
      title: "Pages that show people load faster",
      highlights: [
        {
          kind: "improvement",
          text:
            "Profile pictures no longer travel inside every list that names someone. Each picture is now fetched once and reused everywhere it appears, so boards, backlogs, timelines and planning views that show a whole team start up markedly faster \u2014 and the saving grows with the size of the organisation.",
        },
      ],
    },
  {
    version: "2.529.0",
    date: "2026-11-06",
    title: "Unbilled reimbursables by project",
    highlights: [
      {
        kind: "feature",
        text: "Unbilled reimbursable costs can be read by project, for reports of what is still to be billed.",
      },
    ],
  },
  {
    version: "2.528.1",
    date: "2026-11-06",
    title: "Update screen shows the right version",
    highlights: [
      {
        kind: "fix",
        text: "Admin \u203a Updates labels the offered update with its own version and tag, and no longer offers the running version's rebuild while a newer release is still being published.",
      },
    ],
  },
  {
    version: "2.528.0",
    date: "2026-11-06",
    title: "Add reimbursables to an invoice",
    highlights: [
      {
        kind: "feature",
        text: "Add reimbursables: a draft invoice with a project adds the project's unbilled bills and reimbursable expenses at cost plus markup, as one line or two, and marks each cost billed so it is never billed twice. Markup posts to revenue, the cost to a new Reimbursable Cost Recovery account.",
      },
    ],
  },
  {
    version: "2.527.0",
    date: "2026-11-06",
    title: "Markup on reimbursable costs",
    highlights: [
      {
        kind: "feature",
        text: "Set a markup on reimbursable costs: an org default in finance settings, overridden per project in its fee terms and again per bill. Bills now show the markup that applies and where it comes from.",
      },
    ],
  },
  {
    version: "2.526.0",
    date: "2026-11-05",
    title: "Reimbursable expenses",
    highlights: [
      {
        kind: "feature",
        text: "Invoices can be tied to a project, and expenses can be marked reimbursable (billable to the client), the groundwork for re-billing costs with markup.",
      },
    ],
  },
  {
    version: "2.525.0",
    date: "2026-11-04",
    title: "Close and reopen phases",
    highlights: [
      {
        kind: "improvement",
        text: "Phases can now be closed and reopened from the phase details. With the closing rule on, closing asks for a supporting file or a reason, and the panel shows who closed it and when.",
      },
    ],
  },
  {
    version: "2.524.0",
    date: "2026-11-04",
    title: "The closing rule for deliverables and phases",
    highlights: [
      {
        kind: "feature",
        text: "The closing rule now covers deliverables and phases: accepting a deliverable or closing a phase needs a supporting file or a reason, and closed records are read-only until reopened.",
      },
    ],
  },
  {
    version: "2.523.0",
    date: "2026-11-04",
    title: "A closing rule for work items",
    highlights: [
      {
        kind: "feature",
        text: "Workflows: an optional closing rule. An item can't be moved to Done without a supporting file attached or a recorded reason one isn't needed, and it's read-only once closed until reopened. Turn it on for the organization in Settings \u2192 Organization \u2192 Workflows; each project can follow the org or switch it on or off.",
      },
    ],
  },
  {
    version: "2.522.0",
    date: "2026-11-04",
    title: "Plugins on project cards",
    highlights: [
      {
        kind: "feature",
        text: "Plugins can show a line on each Projects card, such as the current phase and its % complete, and one plugin's error no longer blanks the whole page.",
      },
    ],
  },
  {
    version: "2.521.0",
    date: "2026-11-04",
    title: "Time-off balances",
    highlights: [
      {
        kind: "feature",
        text: "Time off: see requested, approved, used and remaining time off for the year. Admins see everyone and can set a person's allowance; everyone else sees only their own.",
      },
    ],
  },
  {
    version: "2.520.0",
    date: "2026-11-04",
    title: "Automatic project numbers",
    highlights: [
      {
        kind: "feature",
        text: "Projects: set a project-number standard such as YY-NNN in Organization settings, and new projects are numbered automatically from this year's sequence, with an optional naming pattern. Numbers show on project cards and can be searched.",
      },
    ],
  },
  {
    version: "2.519.0",
    date: "2026-11-04",
    title: "Categories for internal time",
    highlights: [
      {
        kind: "feature",
        text: "Time Tracking: log time that isn't on a project as overhead, business development or professional development (categories set per organization), and see it reported separately from project time, including in the CSV export.",
      },
    ],
  },
  {
    version: "2.510.0",
    date: "2026-11-03",
    title: "Pick up a walkthrough where you left off",
    highlights: [
      {
        kind: "improvement",
        text: "The Walkthroughs menu in the top bar now lists plugin walkthroughs too, and offers to resume where you left off or start over. The step counter on the card lets you jump to any step, and marks the steps where you left feedback or asked a question.",
      },
    ],
  },
  {
    version: "2.508.2",
    date: "2026-11-01",
    title: "Governance counts what Cosmo was actually shown",
    highlights: [
      {
        kind: "fix",
        text: "The agent governance page now records every tool result Cosmo\u2019s data gate judged, so its withhold rate reflects your data instead of sitting near zero. It had only been counting prompts \u2014 which the gate always passes \u2014 so a database result that was withheld from the model left no evidence of it unless that result also happened to mint a reference token.",
      },
    ],
  },
  {
    version: "2.508.1",
    date: "2026-11-01",
    title: "Import a Program Increment",
    highlights: [
      {
        kind: "fix",
        text: "A spreadsheet of intervals can now bring in Program Increments. The importer offered every other kind \u2014 sprints, phases, releases \u2014 but not PIs, so the one timebox your PI planning is organised around had to be created by hand.",
      },
    ],
  },
  {
    version: "2.508.0",
    date: "2026-11-01",
    title: "Cosmo knows which projects are yours",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo now starts every conversation knowing which projects you work in, so it can answer \u201chow is Apollo doing\u201d without first hunting for the project by name \u2014 and it will tell you plainly when you ask about a project you do not have access to, instead of reporting it as missing. Where your data classification withholds project names, it works from ids and says so.",
      },
      {
        kind: "fix",
        text: "If your organisation restricts Cosmo to particular projects, that restriction now holds everywhere. It previously applied only when a request happened to name a project, so a question that named none \u2014 reading one ticket by its id, for instance \u2014 was not covered by it.",
      },
      {
        kind: "fix",
        text: "Asking Cosmo to list objectives or sprints without naming a project returned them from every project in the organisation, including ones restricted to their own team. Both now cover only the projects you can open, matching what the rest of Cosmos has always shown you.",
      },
    ],
  },
  {
    version: "2.508.3",
    date: "2026-11-01",
    title: "Routine dependency updates",
    highlights: [
      {
        kind: "improvement",
        text: "Nine libraries moved to their current releases, including a Next.js patch. Nothing changes in how Cosmos works \u2014 this is housekeeping that keeps security scanning meaningful and stops the backlog of updates from turning into a risky jump later.",
      },
    ],
  },
  {
    version: "2.507.0",
    date: "2026-10-31",
    title: "Deliverables belong to a contract",
    highlights: [
      {
        kind: "feature",
        text: "A contract deliverable can now say which contract it is deliverable under, and a project can carry more than one contract. Item numbers are scoped to the contract, so two contracts can each have their own A-001 without clashing \u2014 while deliverables not yet tied to a contract keep the same one-per-code rule they have always had.",
      },
      {
        kind: "feature",
        text: "Deliverables can record the PI objective they serve, the sprint they are planned into, and the gate they are due at \u2014 and the register import accepts all three, so a CDRL planning sheet comes in as it stands instead of being retyped.",
      },
      {
        kind: "improvement",
        text: "Importing a register now understands a few words your spreadsheet uses that Cosmos does not: a deliverable marked \u201cPlanned\u201d arrives as Not Started. Words that mean something Cosmos has no state for are still left blank with a warning, rather than being guessed at.",
      },
    ],
  },
  {
    version: "2.508.4",
    date: "2026-11-01",
    title: "Four major library updates",
    highlights: [
      {
        kind: "improvement",
        text: "The animation, Google integration, form-validation and Claude client libraries each moved up a major version. Nothing changes in how Cosmos works for you \u2014 and Cosmo keeps talking to Claude over exactly the same API version it did before, which the new library would otherwise have changed underneath us.",
      },
    ],
  },
  {
    version: "2.506.4",
    date: "2026-10-31",
    title: "Importing deliverables works again",
    highlights: [
      {
        kind: "fix",
        text: "Importing a deliverables register failed on every row with a message about an unknown \u201cbranchOwner\u201d. The importer was still writing a column that was removed from the database in August, and still offering \u201cBranch owner\u201d as something you could map a spreadsheet column to. Both are gone, and imports create and update deliverables normally again.",
      },
      {
        kind: "fix",
        text: "A deliverable set to \u201cIn Progress\u201d showed an empty Status cell in the deliverables register and sorted to an unpredictable position. The register was missing that one status from its own list.",
      },
    ],
  },
  {
    version: "2.508.5",
    date: "2026-11-01",
    title: "Cancelled work looks cancelled",
    highlights: [
      {
        kind: "fix",
        text: "An item you cancelled is now scratched out on the backlog and the roadmap, the way a finished one already was. Cancelled work was left looking live, so a dropped sub-item read as something still waiting on somebody. \u201CHide done\u201D is unchanged and still hides only finished work \u2014 cancelled items stay visible, because you may still want to reopen or re-plan them.",
      },
    ],
  },
  {
    version: "2.518.0",
    date: "2026-11-03",
    title: "The project name, its tabs and its buttons share one row",
    highlights: [
      {
        kind: "improvement",
        text: "A project\u2019s name and its board tabs were two stacked bars, 90 pixels before a board even started drawing its own. They are now one row: the project on the left, the board tabs scrolling in the middle, and Intervals, Import and settings on the right. A project with many boards still scrolls its tabs, and the buttons on the right stay put while it does.",
      },
    ],
  },
  {
    version: "2.517.0",
    date: "2026-11-03",
    title: "Boards send about seven times less data",
    highlights: [
      {
        kind: "improvement",
        text: "The server now compresses the data it sends to the browser. It always compressed the application\u2019s code and styles, but not the project data itself \u2014 so a board that loaded roughly 900 KB of data was sending all of it uncompressed. The same data now goes over the wire at about a seventh of the size, which is most of the waiting on a slow or distant connection.",
      },
      {
        kind: "improvement",
        text: "Measured on a live board for reference: the page starts drawing in under half a second and the cards appear just under two, with the data arriving at almost exactly the same moment \u2014 so the remaining wait was the transfer itself, not the database or the rendering.",
      },
    ],
  },
  {
    version: "2.516.0",
    date: "2026-11-03",
    title: "The query bar stops taking a third of the screen",
    highlights: [
      {
        kind: "improvement",
        text: "On boards that use the query language, the filter bar was drawing a bordered, padded panel inside a bar that was already bordered and padded \u2014 framing inside framing. Measured on a live sprint board, the bar was 147 pixels tall and the whole chrome above the first card took 338 of 906 (37% of the screen). The panel now sits directly on the bar, and the line naming the board\u2019s saved query shares the bottom row instead of claiming one of its own.",
      },
      {
        kind: "improvement",
        text: "A long saved query on that line is now truncated to one line with the full text on hover, so a board scoped by a sentence-long query no longer pushes its own cards down to make room for it.",
      },
    ],
  },
  {
    version: "2.515.0",
    date: "2026-11-03",
    title: "Every board that filters now has one bar, not two",
    highlights: [
      {
        kind: "improvement",
        text: "The backlog, the calendar, the roadmap, the RAID log and the Gantt now put their filters and their buttons on one bar, finishing what the Kanban and the table started. Each of these drew a filter bar and then a second bar built from identical styling directly beneath it, so the board itself began two bars lower than it needed to.",
      },
      {
        kind: "improvement",
        text: "A board\u2019s bar no longer shrinks when the board beneath it is tall, so the filters and buttons stay the same height however much work is on screen.",
      },
    ],
  },
  {
    version: "2.514.0",
    date: "2026-11-03",
    title: "Custom dashboards actually draw now",
    highlights: [
      {
        kind: "feature",
        text: "A dashboard, portfolio or programme board now renders the widget layout you arranged in its builder. The builder has been able to SAVE a layout for some time, but nothing read it back \u2014 the saved value had exactly one reader in the whole product, the builder reloading its own state \u2014 so an arranged dashboard looked identical to an untouched one. Boards with no saved layout keep the standard panels, which is still every board that exists today.",
      },
      {
        kind: "feature",
        text: "The builder has a way in: \u201CEdit layout\u201D on the board\u2019s own menu, for the board types that can actually show a layout. It needs the same permission as renaming or deleting that board.",
      },
      {
        kind: "improvement",
        text: "Widgets in the builder draw through the same code the board uses, so what you arrange is what you get \u2014 and a widget the board cannot draw says so while you are arranging it, rather than after you save.",
      },
      {
        kind: "fix",
        text: "Saving a layout no longer risks discarding another change made to the same board while the builder was open.",
      },
    ],
  },
  {
    version: "2.513.0",
    date: "2026-11-03",
    title: "The sprint board gives its cards the room back",
    highlights: [
      {
        kind: "improvement",
        text: "A board\u2019s filters and its buttons now share one bar instead of two stacked ones. The filter bar and the toolbar beneath it were built from identical styling, so most boards drew the same bar twice \u2014 and in normal use the second one held just \u201CSelect\u201D on the far left and \u201CNew issue\u201D on the far right, with a wide empty gap between them. On a sprint board that was four horizontal bars before the first card. It is now two, and the cards start that much higher.",
      },
      {
        kind: "improvement",
        text: "The note telling you a board is narrowed by the filter it was saved with no longer takes a bar of its own; it sits with the filters, which is where the rest of \u201Cwhat is narrowing this board\u201D already lives.",
      },
      {
        kind: "fix",
        text: "On organisations using the query language, a board\u2019s buttons no longer wait for its query schema to load before appearing. \u201CNew issue\u201D, \u201CGroup by\u201D and the row-density controls need no schema, and if that request was slow \u2014 or had failed outright \u2014 they were simply absent.",
      },
    ],
  },
  {
    version: "2.512.0",
    date: "2026-11-03",
    title: "Filter by team on every board that filters",
    highlights: [
      {
        kind: "feature",
        text: "The Team filter now works on the backlog, the table, the calendar, the roadmap, the RAID log and the sprint-health dashboard. It had only ever been wired on the Kanban and the Gantt; the other six were handed an empty list of teams, so the control never appeared. A team's work still means the same thing everywhere \u2014 items assigned to that team, plus its members' items that name no team.",
      },
      {
        kind: "improvement",
        text: "Team and Interval are the two filters that sit under \u201CMore filters\u201D, so if you went looking for them on a board and concluded they were missing, that is why. They are one click in, and now present on every board whose filter bar renders.",
      },
      {
        kind: "feature",
        text: "The overview opens on your recent projects rather than the organisation's active ones. It lists the projects you have actually worked in, newest first, over the last 24 hours, 7 days or 30 days \u2014 so the panel whose whole job is to be a starting point stops offering projects you never open. If you have touched nothing in the window it shows the active list and says so, rather than going blank.",
      },
    ],
  },
  {
    version: "2.511.4",
    date: "2026-11-03",
    title: "Save a search as any board that can show it",
    highlights: [
      {
        kind: "feature",
        text: "\u201CSave as board\u201D now offers eleven board types instead of two. A search you have set up can become a Backlog, a Calendar, a Gantt, a Roadmap, a RAID log, a Scrum board, a Dashboard, a Portfolio or a Program board, as well as the Kanban and Table it already offered. Those eleven are exactly the boards that read a saved filter, so the one you pick will actually honour it.",
      },
      {
        kind: "improvement",
        text: "OKRs, the cumulative flow diagram and the two sprint ceremonies are deliberately not on that list: they do not show a filtered list of work items, so a filter saved as one of them would be quietly ignored.",
      },
    ],
  },
  {
    version: "2.511.3",
    date: "2026-11-03",
    title: "Boards show their cards sooner",
    highlights: [
      {
        kind: "improvement",
        text: "A Kanban or sprint board shows its cards as soon as the cards are ready. It used to wait for seven separate requests to all come back before showing anything \u2014 the board, the items, and five more for the filter bar and card badges \u2014 so the slowest of the seven decided how long you looked at a loading screen. All seven still start together; only the two that the cards actually need hold up the board.",
      },
    ],
  },
  {
    version: "2.511.2",
    date: "2026-11-03",
    title: "The cumulative flow board keeps its heading when it is empty",
    highlights: [
      {
        kind: "fix",
        text: "A cumulative flow board with nothing on it yet still shows its title and the note explaining what it needs, instead of replacing the whole board with one line of grey text. It was the last board whose empty screen threw away its own heading.",
      },
    ],
  },
  {
    version: "2.511.1",
    date: "2026-11-03",
    title: "Reaching the board columns without a mouse",
    highlights: [
      {
        kind: "fix",
        text: "A board's columns can be scrolled from the keyboard. The horizontal strip they sit in was not reachable without a pointer, so on a board with nothing on it yet the columns past the right-hand edge \u2014 and their names \u2014 could not be reached at all.",
      },
      {
        kind: "fix",
        text: "The table's \u201CGroup by\u201D control now says what it is to a screen reader and to voice control. Its caption sat beside it as plain text rather than as the control's own label, so the control itself announced nothing.",
      },
    ],
  },
  {
    version: "2.511.0",
    date: "2026-11-03",
    title: "Every board's controls come from one place",
    highlights: [
      {
        kind: "improvement",
        text: "Board toolbars are now one component instead of eleven hand-written ones. They had drifted to four different band heights, two spacings and three background tints, so moving between boards meant the chrome shifted under you even when the controls were the same. One band, one height, one alignment, on every board.",
      },
      {
        kind: "improvement",
        text: "\u201CHide done\u201D is one control rather than three lookalikes. The backlog and RAID log drew a small bordered checkbox; the roadmap drew a larger unbordered one, and the release timeline's level filters a third variant. They are the same control now, and the Gantt keeps its toggle inside the Lenses group where it belongs \u2014 sharing the wording so the two cannot drift apart again.",
      },
      {
        kind: "improvement",
        text: "The primary action is the last thing on every toolbar. The table put its row-density buttons after \u201CNew issue\u201D and the RAID log and backlog put \u201CHide done\u201D after it, so the button you reach for most was in a different position on three boards. The table also drew its filter bar below its toolbar while seven other boards drew it above; it now reads the same way down.",
      },
      {
        kind: "feature",
        text: "The backlog, calendar, roadmap and RAID log can filter by interval. The control was hidden on those four because they handed the filter bar an empty list of intervals \u2014 the backlog and roadmap were already loading them and simply never passed them on. Selecting a Program Increment rolls up its sprints here too, as it already did elsewhere.",
      },
      {
        kind: "fix",
        text: "Saving in the board builder no longer discards the rest of the board's configuration. It wrote only its widget layout over the whole settings blob, which silently erased a saved board's query, a table's chosen columns, and the setting that makes a release timeline read-only \u2014 turning one into an editable Gantt. It now merges instead of replacing.",
      },
      {
        kind: "fix",
        text: "The OKR board's Objectives, Health and Alignment switcher is announced properly by a screen reader. The three were plain buttons with nothing marking them as a set or saying which one was showing, unlike the equivalent switchers on the sprint-health and ceremony boards.",
      },
    ],
  },
  {
    version: "2.509.1",
    date: "2026-11-03",
    title: "Boards put their controls in the same places",
    highlights: [
      {
        kind: "improvement",
        text: "Boards reclaim a strip of vertical space, and their controls line up. Six of them \u2014 Table, Backlog, Calendar, Roadmap, RAID and the dashboards \u2014 were drawing the filter bar inside a second bordered band, so the bar had two underlines, twice the padding and a left edge that did not match the toolbar beneath it. There is now one band per filter bar on every board.",
      },
      {
        kind: "improvement",
        text: "\u201CNew issue\u201D sits on the right of the toolbar on every board that has it. On the Kanban and sprint boards it used to lead the row from the left, so the button you reach for most moved depending on which board you were standing on. The left of each bar is now for what the board is and how much is on it; the right is for what you can do.",
      },
      {
        kind: "fix",
        text: "An empty RAID log now offers \u201CNew issue\u201D. Its no-items screen was built separately from the rest of the board and left the toolbar out, so the one screen whose entire message was \u201Cnothing here yet\u201D was also the one screen with no way to add anything.",
      },
      {
        kind: "fix",
        text: "An empty roadmap keeps its \u201CHide done\u201D and \u201CCollapse all\u201D controls. Turning \u201CHide done\u201D on when every epic is finished emptied the board, which removed the toolbar, which removed the checkbox that did it \u2014 a one-way door out of your own filter.",
      },
      {
        kind: "fix",
        text: "The assistant bubble stays where you put it. It would dodge anything tappable underneath, and on a board that is nearly everything, so it gave up on the bottom-right corner and jumped to the left edge \u2014 then jumped again as you scrolled and different cards passed beneath it. It no longer crosses the screen at all, and once it has stepped aside it stays there while that spot is clear.",
      },
      {
        kind: "fix",
        text: "The calendar's month arrows can be read aloud and spoken to. Both were icon-only buttons with no name at all, so a screen reader announced nothing more than \u201Cbutton\u201D and voice control had nothing to match.",
      },
    ],
  },
  {
    version: "2.509.0",
    date: "2026-11-02",
    title: "A roomier sprint board, and PI filtering that works",
    highlights: [
      {
        kind: "improvement",
        text: "The sprint board gives the board itself back a chunk of the screen. The sprint's name, status, dates, days remaining, item count, progress and goal all still show \u2014 they now share one compact strip instead of a tall header stacked on a second row of sprint pills, so you see cards sooner and scroll less.",
      },
      {
        kind: "feature",
        text: "You can filter a board on a whole Program Increment. Click a PI's name on the sprint row to scope the board to every sprint under it; the chevron beside it still expands and collapses, so picking one sprint works exactly as before.",
      },
      {
        kind: "fix",
        text: "Choosing a Program Increment in a board's Interval filter used to empty the board. Work belongs to a sprint rather than to the PI above it, so nothing ever matched and the result looked like a board with no work in it. It now shows everything in that PI's sprints, on all six board types that offer the filter, and the dropdown says which choices are whole PIs.",
      },
      {
        kind: "feature",
        text: "A project's Filters tab can turn a saved filter into a board. Each filter now carries a \u201CSave as board\u201D action, so you no longer have to know to run the filter on Issues first and find the button there.",
      },
      {
        kind: "fix",
        text: "Moving quickly between boards no longer raises a \u201CSomething went wrong\u201D message. A page animation that gets replaced by the next one reports itself as interrupted, which is normal and harmless \u2014 but it was being offered to you as a bug worth reporting. Genuine errors are unaffected.",
      },
    ],
  },
  {
    version: "2.506.3",
    date: "2026-10-31",
    title: "Classification is decided by your settings, not by the assistant",
    highlights: [
      {
        kind: "fix",
        text: "When deciding how much of a result the assistant may see, Cosmos worked out the classification level from the project named in the assistant's own request. For most organisations that made no difference. But if you had raised one project above your organisation's level, a request that named no project \u2014 or named a different one \u2014 was judged at the lower level. The decision now uses your configured levels only, and ignores anything the assistant supplies.",
      },
      {
        kind: "improvement",
        text: "A consequence worth knowing: if any project in your organisation is raised to CUI or above, the assistant now treats every result as protected, not just results from that project. It can still work with identifiers, statuses and dates \u2014 it will not quote content back to you. This is deliberate: when a request names no project, Cosmos cannot show the answer did not come from the protected one.",
      },
    ],
  },
  {
    version: "2.506.2",
    date: "2026-10-31",
    title: "The assistant can see what it is allowed to see",
    highlights: [
      {
        kind: "fix",
        text: "In deployments that withhold data from the assistant, asking Cosmo to read one thing \u2014 a single ticket, a blocker it just created, a control it just updated \u2014 came back with almost nothing, often not even the item's own identifier, so it could not refer to what it had just read. The safe, structural parts of a single item now come through: identifiers, statuses, priorities and dates. Titles, descriptions, names and other content stay withheld exactly as before.",
      },
    ],
  },
  {
    version: "2.506.1",
    date: "2026-10-31",
    title: "Cosmo can read four more lists",
    highlights: [
      {
        kind: "fix",
        text: "In deployments that withhold data from the assistant, asking Cosmo about blockers, deliverables or change requests returned nothing at all \u2014 not a refusal, just a blank. Those three lists and archiving an item now come back with the parts that are safe to share: codes, statuses, dates and schedule impact. Titles, owners, contract line items and costs stay withheld, exactly as they already were for the matching create and update actions.",
      },
    ],
  },
  {
    version: "2.506.0",
    date: "2026-10-31",
    title: "Three more things you can filter on",
    highlights: [
      {
        kind: "feature",
        text: "Filter by what a duplicate was merged into. \u201cMerged into\u201d takes an item key, so `mergedInto = ACME-12` is everything folded into that ticket, and `mergedInto IS EMPTY` leaves merged duplicates out of a list.",
      },
      {
        kind: "feature",
        text: "Filter by whether an item has sub-items. \u201cHas sub-items\u201d set to false is the leaves \u2014 the work that doesn't break down any further. An archived sub-item doesn't count.",
      },
      {
        kind: "feature",
        text: "Filter by whether an item has attachments. \u201cHas attachments\u201d means a file you are allowed to see: a document restricted to other people never shows up as one, in either direction, because the existence of a file \u2014 and its name \u2014 can itself be sensitive.",
      },
    ],
  },
  {
    version: "2.505.1",
    date: "2026-10-31",
    title: "Save this filter, where you built it",
    highlights: [
      {
        kind: "improvement",
        text: "\u201cSave filter\u201d, \u201cSave as board\u201d and \u201cExport CSV\u201d now sit directly under the query bar, with the query they act on. They used to share a row above it with the saved-views menu and the Watching and Archived toggles \u2014 six outline buttons that looked identical and did two unrelated kinds of thing. Above the bar is now only what changes which items you see; below it is what you can do with them.",
      },
      {
        kind: "fix",
        text: "A brand-new organisation can create its first issue from the Issues page. \u201cNew issue\u201d lived in the results header, which only appeared once there were results \u2014 so an empty Issues page offered no way to add anything to it.",
      },
      {
        kind: "fix",
        text: "A query that fails to run no longer takes the controls with it. Saving, exporting and creating stay on screen whatever the results are doing, which is when you most want to change the query rather than lose it.",
      },
    ],
  },
  {
    version: "2.505.0",
    date: "2026-10-31",
    title: "The filter you want, findable",
    highlights: [
      {
        kind: "fix",
        text: "Searching a filter's values works again. Typing a sprint's name into the Sprint picker \u2014 or a person's name, a project, a status, a label \u2014 matched nothing, because a list that showed extra context searched only that context and stopped searching the names themselves. The lists had the values all along; they could not be typed for.",
      },
      {
        kind: "improvement",
        text: "\u201cAdd filter\u201d now answers to the word you'd actually type. Sprint responds to \u201cinterval\u201d and \u201citeration\u201d, Program increment to \u201cpi\u201d, and Interval kind to \u201cphase\u201d or \u201crelease\u201d \u2014 and every field now carries a one-line explanation of what it means, so Ancestor says \u201cany item above this one, at any depth\u201d rather than leaving you to guess.",
      },
      {
        kind: "fix",
        text: "Picking a program increment offers program increments. Sprint and Program increment are separate filters over the same timeboxes, but both listed every interval in the org with nothing to tell a PI from a sprint from a phase. Each now offers only what it can match, and every option names its kind.",
      },
      {
        kind: "fix",
        text: "When filter options fail to load, Issues now says so and offers a retry, instead of quietly removing \u201cNew item\u201d and \u201cSave as board\u201d and looking like a page that never had them.",
      },
    ],
  },
  {
    version: "2.504.0",
    date: "2026-10-30",
    title: "Three more things you can filter on",
    highlights: [
      {
        kind: "feature",
        text: "Queries can now use three details a ticket already carried but could not be searched by: the identifier an imported ticket has in the system it came from (externalId \u2014 separate from its key), the status that system called it before import (sourceStatus), and the note written when a ticket was cancelled (cancelNote). Cancel reason and external key were already searchable; their companions were not.",
      },
    ],
  },
  {
    version: "2.503.0",
    date: "2026-10-29",
    title: "Cosmo can find your notes",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo can now list notes, so you can ask it what notes exist and have it edit or remove one. It could already create, edit and delete them \u2014 but editing needed a note's id and nothing could tell it one, so two of those three were unusable in practice. Your private notes stay private: Cosmo only ever sees your own plus the ones shared with the organisation.",
      },
    ],
  },
  {
    version: "2.502.1",
    date: "2026-10-29",
    title: "Cancelled sub-items are crossed out",
    highlights: [
      {
        kind: "fix",
        text: "A sub-item you had cancelled still looked outstanding in its parent's list, because only finished sub-items were crossed out. Cancelled ones now are too, whatever the reason given \u2014 including overcome by events. Cancelled work still does not count as delivered in sprint figures or progress, which is the point of keeping it a separate status.",
      },
    ],
  },
  {
    version: "2.502.0",
    date: "2026-10-29",
    title: "Screenshots attach again, and documents now too",
    highlights: [
      {
        kind: "fix",
        text: "Attaching a screenshot to a feedback ticket failed with a server error. The cause was in the filename: a macOS screenshot has an unusual invisible space before the AM or PM, which could not be put in the header that carries the filename. Any file whose name contains characters like that now uploads, and downloads keep their real name instead of showing escape codes.",
      },
      {
        kind: "feature",
        text: "Feedback tickets now take documents as well as images \u2014 Word, Excel, PowerPoint, PDF, CSV, text and JSON \u2014 and the size limit has gone from 8 MB to 25 MB, matching chat. Documents download rather than opening in the browser, which is deliberate.",
      },
    ],
  },
  {
    version: "2.501.1",
    date: "2026-10-29",
    title: "Triaging feedback through Cosmo needs admin rights",
    highlights: [
      {
        kind: "fix",
        text: "Asking Cosmo to change a feedback item's status \u2014 plan it, decline it, mark it done \u2014 only needed ordinary member rights, while doing the same thing on the feedback page correctly asked for admin. Cosmo now applies the same rule the page does. Filing feedback and reading it are unchanged and still open to everyone.",
      },
    ],
  },
  {
    version: "2.501.0",
    date: "2026-10-29",
    title: "Cosmo can read a ticket",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo can now read a work item in full, including its description. It could already search, list and update items, and could even WRITE a description \u2014 but every way it had of reading one left the body out, so asking what a ticket actually says got an answer built from the title alone.",
      },
    ],
  },
  {
    version: "2.500.0",
    date: "2026-10-29",
    title: "Cosmo lets a project manager run their project",
    highlights: [
      {
        kind: "fix",
        text: "If you manage a project without holding org-wide edit rights, Cosmo refused to create or change its risks, blockers, deliverables, change requests, milestones, goals and KPIs \u2014 fifteen actions you could do perfectly well on the project's own pages. It now allows exactly what the app allows: the org-wide permission, or being a manager of that project.",
      },
    ],
  },
  {
    version: "2.499.2",
    date: "2026-10-29",
    title: "Cosmo asks about a project before reading its hours",
    highlights: [
      {
        kind: "fix",
        text: "Asking Cosmo for time entries on a named project did not check whether you may open that project. Whose hours you can see was always enforced, so this never exposed anyone outside your own reports \u2014 but a supervisor could ask about a report's hours on a project restricted to its own team, and have that project confirmed as real. Cosmo now applies the same project check the time page does.",
      },
    ],
  },
  {
    version: "2.499.1",
    date: "2026-10-29",
    title: "The Issues toolbar stops running off the edge",
    highlights: [
      {
        kind: "fix",
        text: "On a narrower window the row of controls above the issue list \u2014 Saved, Save filter, Save as board, Watching, Archived, Export CSV \u2014 ran off the left edge instead of wrapping onto a second line, so the first of them simply were not on screen. They now wrap.",
      },
    ],
  },
  {
    version: "2.499.0",
    date: "2026-10-29",
    title: "Save as board, where you built the filter",
    highlights: [
      {
        kind: "improvement",
        text: "\"Save as board\" now sits next to \"Save filter\", above the list \u2014 so once you have filtered to what you want, by dropdown or by query, the way to keep it as a board is right where you are. It used to be tucked into the small grey count line below the filter bar, which is a long way from the filter you just built and easy never to notice at all.",
      },
      {
        kind: "fix",
        text: "A filter that currently matches nothing can now be saved as a board. The button was hidden whenever the list came back empty, which is backwards: a board tracks the filter from then on, so an empty one today is exactly the thing you may want watching \u2014 and it was impossible to make.",
      },
      {
        kind: "fix",
        text: "A board saved from a query could briefly show every item in its project instead of the ones it was saved for, if the query language was unavailable to your browser for a moment. It now shows nothing and says why, rather than quietly showing you more than the board is about.",
      },
    ],
  },
  {
    version: "2.498.1",
    date: "2026-10-28",
    title: "The side panel stops following your mouse",
    highlights: [
      {
        kind: "fix",
        text: "Dragging the side panel's edge to resize it could leave the panel stuck to your pointer afterwards \u2014 its edge following the mouse with no button held, and the page slowing down the longer you moved. It now stops when you let go, however you let go.",
      },
    ],
  },
  {
    version: "2.498.0",
    date: "2026-10-28",
    title: "Cosmo in Slack and Teams can use your plugins",
    highlights: [
      {
        kind: "fix",
        text: "Tools that plugins add \u2014 whiteboards, for instance \u2014 now work when you talk to Cosmo in Slack or Teams. They already worked in the app, and nothing reported the difference, so asking the bot for something it could not reach simply looked like it had chosen not to.",
      },
      {
        kind: "fix",
        text: "When something goes wrong inside a tool, Cosmo no longer guesses at why. It had started explaining failures by blaming whatever it could find in its own instructions \u2014 once telling someone a whiteboard was too large when the real cause was a restart \u2014 and sending them off to shorten a request that was perfectly fine.",
      },
    ],
  },
  {
    version: "2.497.0",
    date: "2026-10-28",
    title: "Ask Cosmo for a diagram and get one",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo can now draw a real diagram on a whiteboard \u2014 labelled rows of boxes with arrows between them \u2014 instead of only columns of sticky notes. Ask for something like an on-prem, IaaS, PaaS and SaaS breakdown and you get boxes and the relationships between them, which is the part a diagram exists to show.",
      },
    ],
  },
  {
    version: "2.496.0",
    date: "2026-10-28",
    title: "Turn a saved filter into a board",
    highlights: [
      {
        kind: "feature",
        text: "Saved filters now have a Save as board action of their own. Turning one into a board used to mean running it first and then finding a separate button, so there was nothing to tell you a board was possible from a filter at all. Picking it names the board after the filter, so usually there is nothing left to type.",
      },
      {
        kind: "fix",
        text: "A board saved straight after picking a filter could end up showing every item in the project instead of the ones the filter matches. It now waits until it knows what the filter covers, and says so while it is working that out.",
      },
    ],
  },
  {
    version: "2.495.0",
    date: "2026-10-28",
    title: "Open a whiteboard Cosmo made, in one click",
    highlights: [
      {
        kind: "feature",
        text: "When Cosmo creates a whiteboard it now shows a card you can click to open it, the same way it does for a work item it created. Before this, Cosmo would tell you the board existed and leave you to go and find it.",
      },
    ],
  },
  {
    version: "2.494.1",
    date: "2026-10-28",
    title: "The Cosmo button stays put",
    highlights: [
      {
        kind: "fix",
        text: "The floating Cosmo button steps aside when it would cover a link or a control. It could get stuck doing that \u2014 darting around the screen instead of settling on a spot. It now picks one clear spot and stays there.",
      },
    ],
  },
  {
    version: "2.494.0",
    date: "2026-10-28",
    title: "One filter bar: add a filter however you are filtering",
    highlights: [
      {
        kind: "improvement",
        text: "The two ways to filter Issues are now called Filters and CQL, instead of Basic and Advanced. The old names suggested one was simply better than the other; the new ones say what each actually is \u2014 dropdowns, or the query written as text.",
      },
      {
        kind: "feature",
        text: "Add filter now sits beside the CQL editor too. Queries that use grouping, OR or history can't be shown as dropdowns, so those were exactly the queries with no way to add a filter at all. Picking one now adds it to what you already have, leaving the rest of the query untouched.",
      },
      {
        kind: "feature",
        text: "Typing a saved filter's name into the search box now offers that filter, instead of searching your issues for those words. The menu that holds saved filters is now called Saved, so it is clear it holds the ones you kept rather than a way to add a new one.",
      },
    ],
  },
  {
    version: "2.493.0",
    date: "2026-10-28",
    title: "Ask Cosmo to add to a whiteboard you already have",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo could make a new whiteboard; now it can add to one that already exists. Tell it what to put on a board and it places the work below whatever is there, so nothing already drawn is covered. If you have the board open at the time, the addition appears when you refresh.",
      },
    ],
  },
  {
    version: "2.492.1",
    date: "2026-10-28",
    title: "The search box notices when you have typed a query",
    highlights: [
      {
        kind: "fix",
        text: "The search box on Issues looks for what you type as a phrase, so typing something like `type = feature` into it searched for those words and found nothing \u2014 with no hint that it had been read as text rather than run as a query. When what you type looks like a query, the box now offers to run it as one.",
      },
    ],
  },
  {
    version: "2.492.0",
    date: "2026-10-28",
    title: "Whiteboards: images stay, and so does everyone else's work",
    highlights: [
      {
        kind: "fix",
        text: "An image put on a whiteboard was never actually saved. The picture appeared while you worked and was gone when the board reopened, because only the shapes were stored and not the image data behind them. Images now save and come back, and a board accepts them only as real images, with a size limit.",
      },
      {
        kind: "fix",
        text: "While two people drew on the same board at once, one person's edit could delete a shape the other had just made \u2014 for everybody, including its author. A client was treating \"a shape I have not received yet\" as \"a shape that was deleted\". It now removes only what it had itself.",
      },
      {
        kind: "feature",
        text: "Cosmo can work with whiteboards: list the boards you can open, describe one, and create a new board \u2014 either from a template or laid out from what you tell it, as titled columns of sticky notes. A board Cosmo makes is private to you until you share it.",
      },
    ],
  },
  {
    version: "2.491.2",
    date: "2026-10-28",
    title: "`==` works in the query bar",
    highlights: [
      {
        kind: "fix",
        text: "Typing `type == feature` in the query bar reported two errors about expecting a value, neither of which mentioned that the operator should be a single `=`. Anyone who has written code types `==` without thinking, so the query language now accepts it and treats it as `=`. Saved filters and links are unaffected \u2014 a query is still written back with a single `=`.",
      },
    ],
  },
  {
    version: "2.491.1",
    date: "2026-10-27",
    title: "Whiteboard tools can reach Cosmo",
    highlights: [
      {
        kind: "fix",
        text: "A plugin may only give Cosmo tools in a data area the product recognises, so that an organization can switch that area off. Whiteboard was not one of those areas, which meant its tools would have been quietly dropped rather than offered. It is now.",
      },
    ],
  },
  {
    version: "2.491.0",
    date: "2026-10-27",
    title: "Plugins can give Cosmo their own tools",
    highlights: [
      {
        kind: "feature",
        text: "A plugin can now hand Cosmo tools of its own, so asking the assistant about something a plugin owns no longer runs into a wall. The tools appear only for organizations that have the plugin switched on, they disappear when it is switched off, and a plugin can never take over the name of a built-in tool. Nothing changes for an organization with no plugins enabled.",
      },
    ],
  },
  {
    version: "2.490.0",
    date: "2026-10-27",
    title: "Archive with Cosmo, and the query language for everyone",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo can archive work items now, and restore them. Archiving takes a ticket out of the active lists without destroying it, and it can be undone \u2014 which is what people usually mean by \"clear these out\". Until now Cosmo had no way to do it, so the only thing it could offer was deletion.",
      },
      {
        kind: "fix",
        text: "Cosmo will no longer delete a work item unless you are an org owner or admin, and says so, pointing at archiving instead. Deletion is permanent and takes the item's comments and history with it, so it is not something an assistant should do on a sentence from someone whose role doesn't carry it \u2014 including when a work role has granted the delete permission.",
      },
      {
        kind: "feature",
        text: "The query language is now on for every organization rather than switched on one at a time. Searching with `reporter = \"Ada Lovelace\"`, saved filters, filter subscriptions and the query bar on Issues are available without anyone having to enable them. An organization that wants it off can still turn it off.",
      },
    ],
  },
  {
    version: "2.489.0",
    date: "2026-10-27",
    title: "Ask Cosmo for the tickets someone raised",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo can now find work items by who CREATED them, not only by who they are assigned to \u2014 \"the tickets Dana raised last week\", or \"the ones I filed\". Filing a ticket and owning it are different things, and until now only the second was searchable, so a ticket someone raised and handed off was effectively invisible. Every item Cosmo lists also comes back with the name of whoever created it, and someone who has since left the organization is still named on the work they left behind.",
      },
    ],
  },
  {
    version: "2.488.0",
    date: "2026-10-27",
    title: "Foreman can finish the cleanup work it files",
    highlights: [
      {
        kind: "fix",
        text: "Foreman refuses to change any test that already existed, because deleting a failing test is the easiest way to fake a passing build. That rule was also blocking the one job it cannot be done without: removing dead code. Delete a module and the test OF that module has to go too, or the build fails on an import of something that is no longer there \u2014 so every cleanup ticket the nightly sweep filed was unfinishable, and waited for a person who had nothing to decide. Foreman may now remove a test when the thing it tested is provably gone from the same change, and only then. A test for code that still exists is refused exactly as before.",
      },
    ],
  },
  {
    version: "2.487.0",
    date: "2026-10-26",
    title: "Find and show who created an item",
    highlights: [
      {
        kind: "feature",
        text: "Search by who created an item, and see their name on the results. `reporter = \"Ada Lovelace\"` (or `creator`) works in the query bar and saved filters, the search API returns the reporter on every row, and Cosmo can now answer \"who created this?\" and \"find the tickets this person raised\" instead of only matching on assignee.",
      },
      {
        kind: "fix",
        text: "People who have left your organization are named again on the work they left behind. Their items, and the items still assigned to them, had started showing no name at all \u2014 searching for them by name turned up nothing. Both now read correctly, while removed people stay out of the pickers you assign from.",
      },
    ],
  },
  {
    version: "2.486.0",
    date: "2026-10-25",
    title: "Automations in project settings",
    highlights: [
      {
        kind: "feature",
        text: "Project settings \u2192 Automations: build rules that move, assign, label, comment on or notify about items when they change or on a schedule, or start from a template (a parent that follows its children, closing stale items, archiving closed ones, assigning on start, reminders). Each rule shows what it does, can be switched off, and keeps a log of its runs.",
      },
    ],
  },
  {
    version: "2.485.0",
    date: "2026-10-25",
    title: "See a schedule change's impact before saving",
    highlights: [
      {
        kind: "feature",
        text: "See what a schedule change does before you save it. When you drag an item on the Gantt and it pushes other items, widens a parent, or gives someone more to do at once, Cosmos shows what will change and asks before saving. Plugins can add their own rows, such as fees, rates or hours. A plain move still saves straight away.",
      },
    ],
  },
  {
    version: "2.484.0",
    date: "2026-10-25",
    title: "Dashboard panel engine (beta)",
    highlights: [
      {
        kind: "feature",
        text: "Dashboards groundwork (beta): the panel engine that turns a saved query into a chart or table, previewed as you build it. Every viewer sees only the items they can open.",
      },
    ],
  },
  {
    version: "2.483.0",
    date: "2026-10-25",
    title: "Gantt: overlapping phases ask first",
    highlights: [
      {
        kind: "feature",
        text: "Gantt: overlapping phases ask first, and changes are read out. Dropping an item onto a sibling's dates now asks whether to run them in parallel or push the other one later or earlier, and one undo takes the whole change back. Screen readers announce each move, undo and redo, with the new dates and how many other items moved.",
      },
    ],
  },
  {
    version: "2.482.7",
    date: "2026-10-25",
    title: "Integration code cleanup",
    highlights: [
      {
        kind: "fix",
        text: "Internal cleanup of integration code. No visible change.",
      },
    ],
  },
  {
    version: "2.482.6",
    date: "2026-10-25",
    title: "New-project wizard drops the unused slug",
    highlights: [
      {
        kind: "fix",
        text: "The new-project wizard no longer shows a project 'slug' that was never used.",
      },
    ],
  },
  {
    version: "2.482.5",
    date: "2026-10-25",
    title: "UI component cleanup",
    highlights: [
      {
        kind: "fix",
        text: "Internal cleanup of unused UI components. No visible change.",
      },
    ],
  },
  {
    version: "2.482.4",
    date: "2026-10-25",
    title: "Time tracking code cleanup",
    highlights: [
      {
        kind: "fix",
        text: "Internal cleanup of time tracking code. No visible change.",
      },
    ],
  },
  {
    version: "2.482.3",
    date: "2026-10-25",
    title: "Group a table board by Type",
    highlights: [
      {
        kind: "fix",
        text: "Grouping a table board by Type now works: rows group under each type's name.",
      },
    ],
  },
  {
    version: "2.482.2",
    date: "2026-10-25",
    title: "RAID card menu matches your role",
    highlights: [
      {
        kind: "fix",
        text: "The RAID log's card menu matches your role. Anyone can open an item or copy its link from the RAID log. Recategorizing, highlighting and archiving need edit rights, and deleting needs delete rights. Delete asks first.",
      },
    ],
  },
  {
    version: "2.482.1",
    date: "2026-10-25",
    title: "Missed weekly digests still send",
    highlights: [
      {
        kind: "fix",
        text: "A weekly or monthly emailed saved filter whose send time fell during an outage now goes out late, instead of skipping its whole period.",
      },
    ],
  },
  {
    version: "2.482.0",
    date: "2026-10-25",
    title: "Work-item actions in the API reference",
    highlights: [
      {
        kind: "feature",
        text: "The API reference now documents commenting on work items (and editing and deleting comments), watching them, and duplicating, merging and splitting them per assignee. A comment posted with an API key now shows its author's name.",
      },
    ],
  },
  {
    version: "2.481.3",
    date: "2026-10-25",
    title: "Keyboard scrolling on long pages",
    highlights: [
      {
        kind: "fix",
        text: "Keyboard users can scroll long pages: the main content area now takes focus (with a visible ring), and Skip to content moves focus there.",
      },
    ],
  },
  {
    version: "2.481.2",
    date: "2026-10-25",
    title: "Teams channels skip old changes",
    highlights: [
      {
        kind: "fix",
        text: "Teams channels don't post a backlog of old changes. After an outage, a channel linked to a project skips changes more than two hours old instead of posting a card a minute about each of them.",
      },
    ],
  },
  {
    version: "2.481.1",
    date: "2026-10-25",
    title: "Background jobs run in production",
    highlights: [
      {
        kind: "fix",
        text: "Background jobs (webhooks, automations, Teams and Outlook sync, filter emails, cleanup) now run in production; they never started there before. Admin \u2192 Updates shows each job's status, and the first run skips stale notifications instead of sending a burst.",
      },
    ],
  },
  {
    version: "2.481.0",
    date: "2026-10-25",
    title: "Ask about a walkthrough step as a conversation",
    highlights: [
      {
        kind: "feature",
        text: "Ask about this is now a conversation: follow-up questions keep the earlier answers in context, with a New conversation reset, and the thread is cleared when the walkthrough closes. Closing a walkthrough part-way offers Resume at the same step.",
      },
    ],
  },
  {
    version: "2.480.0",
    date: "2026-10-24",
    title: "Notification kinds named in full",
    highlights: [
      {
        kind: "feature",
        text: "Notification filters now name each kind in full ('Comment added' rather than 'Added'), so different kinds no longer share a label, and plugins can label their own notification kinds.",
      },
    ],
  },
  {
    version: "2.479.1",
    date: "2026-10-24",
    title: "Feedback and expenses follow team-limited projects",
    highlights: [
      {
        kind: "fix",
        text: "Security: feedback and expenses filed under a project limited to its team are now visible only to that team, including in the feedback inbox counts, finance totals and data exports. Feedback and expenses under no project stay visible to the whole organization.",
      },
    ],
  },
  {
    version: "2.479.0",
    date: "2026-10-24",
    title: "Make someone else an owner",
    highlights: [
      {
        kind: "feature",
        text: "An owner can now make another member an owner from Manage roles, with a confirmation that names the person. An organization always keeps at least one owner, even when two owners change roles at the same moment.",
      },
    ],
  },
  {
    version: "2.478.2",
    date: "2026-10-24",
    title: "Team-limited projects: the remaining writes",
    highlights: [
      {
        kind: "fix",
        text: "Security: meetings, time entries, contracts and custom fields in a project limited to its team can no longer be created or changed by people outside the team. Before, these writes skipped the project's visibility check.",
      },
    ],
  },
  {
    version: "2.478.1",
    date: "2026-10-24",
    title: "Event worker health in Admin",
    highlights: [
      {
        kind: "improvement",
        text: "Admin \u2192 Updates now shows whether the background worker that sends webhooks and runs automations is keeping up, and says so when it looks stopped.",
      },
    ],
  },
  {
    version: "2.478.0",
    date: "2026-10-24",
    title: "Subscribe to a saved filter (beta)",
    highlights: [
      {
        kind: "feature",
        text: "Subscribe to a saved filter (beta): get it by email weekdays, daily, weekly, monthly or on your own schedule, for yourself or your team. Everyone receives only the items they can open, and one click unsubscribes.",
      },
    ],
  },
  {
    version: "2.477.0",
    date: "2026-10-24",
    title: "Automation rules (API)",
    highlights: [
      {
        kind: "feature",
        text: "Automation rules (API, with the settings screen to follow). When an item is created, changed or moved, or on a schedule, and it matches a query, a rule can move it, set fields, assign it, label it, comment, notify people, send a webhook or archive it. Rules act with their owner's access, follow the project's workflow, and switch themselves off rather than loop.",
      },
    ],
  },
  {
    version: "2.476.1",
    date: "2026-10-24",
    title: "Org-wide permissions stop at team-limited projects",
    highlights: [
      {
        kind: "fix",
        text: "Security: on a project limited to its team, an org-wide permission (such as managing sprints or deleting items) no longer lets someone outside the team change it. Org owners and admins are unaffected.",
      },
    ],
  },
  {
    version: "2.476.0",
    date: "2026-10-24",
    title: "Clear, preview and filter notifications",
    highlights: [
      {
        kind: "feature",
        text: "Clear one notification or all of them; hover a notification to preview it, and the item it's about; filter the bell by kind.",
      },
    ],
  },
  {
    version: "2.475.1",
    date: "2026-10-24",
    title: "Team-limited projects block outside writes",
    highlights: [
      {
        kind: "fix",
        text: "Security: on a project limited to its team, people outside the team can no longer create, change or delete anything in it. Before, they couldn't see the project's work but could still write to it.",
      },
    ],
  },
  {
    version: "2.475.0",
    date: "2026-10-24",
    title: "Work-item writes in the API reference",
    highlights: [
      {
        kind: "feature",
        text: "The API reference now documents creating, updating and deleting work items, one at a time or in bulk. API keys need items:write to create and update, and items:delete to delete.",
      },
    ],
  },
  {
    version: "2.474.3",
    date: "2026-10-24",
    title: "Teams tabs load cleanly",
    highlights: [
      {
        kind: "fix",
        text: "Cosmos tabs in Teams load without console errors. The tabs can now fetch Microsoft's current list of Teams hosts. Before, the browser blocked it and they fell back to the copy built into the Teams library.",
      },
    ],
  },
  {
    version: "2.474.2",
    date: "2026-10-24",
    title: "Comment moderation stays in its project",
    highlights: [
      {
        kind: "fix",
        text: "Security: a project manager can moderate comments only in the projects they manage. Before this, they could delete comments in other projects too.",
      },
    ],
  },
  {
    version: "2.474.1",
    date: "2026-10-24",
    title: "The audit log says how each change was made",
    highlights: [
      {
        kind: "fix",
        text: "The audit log now records whether each change was made in the app or with an API key, and which key.",
      },
    ],
  },
  {
    version: "2.474.0",
    date: "2026-10-24",
    title: "Webhooks are delivered",
    highlights: [
      {
        kind: "feature",
        text: "Webhooks now fire: subscribed endpoints receive signed work-item events, delivered in the background with retries. Each delivery re-checks its address at send time and refuses private or internal destinations.",
      },
    ],
  },
  {
    version: "2.473.0",
    date: "2026-10-24",
    title: "Mark notifications read or unread from the bell",
    highlights: [
      {
        kind: "feature",
        text: "Each notification in the bell can now be marked read or unread on its own, and the unread count updates to match.",
      },
    ],
  },
  {
    version: "2.472.0",
    date: "2026-10-24",
    title: "Cosmos in your Teams chats and channels",
    highlights: [
      {
        kind: "feature",
        text: "Get your Cosmos notifications (assigned to you, mentions, due tomorrow) in a chat with Cosmos in Microsoft Teams, chosen under Preferences. Project admins can link a channel with \"@Cosmos link KEY\" to post the project's new items and status changes there. Messages show an item's key, title and a link, never its description or comments, and restricted items show only their key.",
      },
    ],
  },
  {
    version: "2.471.3",
    date: "2026-10-24",
    title: "No stray error when the query language is off",
    highlights: [
      {
        kind: "fix",
        text: "Pages no longer log a failed request when the Cosmos Query Language (beta) is switched off for the organization.",
      },
    ],
  },
  {
    version: "2.471.2",
    date: "2026-10-24",
    title: "The bell shows all your notifications",
    highlights: [
      {
        kind: "fix",
        text: "The notification bell now scrolls through all your notifications, loading older ones as you go, and its badge shows your real unread count instead of the unread among the latest ten.",
      },
    ],
  },
  {
    version: "2.471.1",
    date: "2026-10-24",
    title: "API keys limited to projects stay in them",
    highlights: [
      {
        kind: "fix",
        text: "Security: an API key limited to some projects can now only change those projects. Before this, it could create and delete work in any project of the org.",
      },
    ],
  },
  {
    version: "2.471.0",
    date: "2026-10-24",
    title: "Boards and the assistant speak the query language",
    highlights: [
      {
        kind: "feature",
        text: "Boards and the assistant now speak the Cosmos Query Language (beta): narrow any board with a query and Clear back to its own scope, ask the assistant to search across all your projects, or describe a filter in plain words and let AI write the query for you to check.",
      },
    ],
  },
  {
    version: "2.470.2",
    date: "2026-10-24",
    title: "Delete an unused workflow",
    highlights: [
      {
        kind: "fix",
        text: "Settings \u2192 Workflows can now delete a workflow that nothing follows, after a confirmation. A workflow that is a project's default or assigned to an item type can't be deleted.",
      },
    ],
  },
  {
    version: "2.470.1",
    date: "2026-10-24",
    title: "Inbox links open the right item",
    highlights: [
      {
        kind: "fix",
        text: "Clicking a notification in the Inbox now opens the item it is about. Before, every Inbox link pointed to a page that did not exist.",
      },
    ],
  },
  {
    version: "2.470.0",
    date: "2026-10-24",
    title: "One category per status",
    highlights: [
      {
        kind: "feature",
        text: "Every board, report and filter now reads a status column's category from the status itself, so a status means the same thing everywhere. Settings \u2192 Workflows \u2192 Statuses lists any status whose boards disagreed on its category and lets an admin keep the status's category or adopt a board's.",
      },
    ],
  },
  {
    version: "2.469.0",
    date: "2026-10-24",
    title: "Search work items across projects in the API",
    highlights: [
      {
        kind: "feature",
        text: "The API reference now documents searching work items across projects: GET /work-items, GET /work-items/search, and POST /work-items/search with a JSON filter. API keys need the read scope for them.",
      },
    ],
  },
  {
    version: "2.468.1",
    date: "2026-10-24",
    title: "Tighter API key visibility",
    highlights: [
      {
        kind: "fix",
        text: "API keys limited to some projects now see only the people on those projects in the member list and the work-item filters. A work item's change history in the API shows before-and-after values only for the item's own reviewed fields.",
      },
    ],
  },
  {
    version: "2.468.0",
    date: "2026-10-24",
    title: "Query language: history, hierarchy and richer sorting",
    highlights: [
      {
        kind: "feature",
        text: "Query language (beta): search history with WAS and CHANGED (for example: status CHANGED FROM Review TO \"In Progress\" AFTER -14d), filter by everything under an epic (ancestor = ACME-1), by milestone, and by empty or matching custom fields, and sort by assignee, status, project or a custom field.",
      },
    ],
  },
  {
    version: "2.467.0",
    date: "2026-10-24",
    title: "Edit a client after it is created",
    highlights: [
      {
        kind: "feature",
        text: "A client's name, legal name, contact details, website, notes and active status can now be corrected after the client is created. Anyone with permission to update CRM records can make the change, and it is recorded in the audit log.",
      },
    ],
  },
  {
    version: "2.466.0",
    date: "2026-10-24",
    title: "Reinstall a rebuilt release from Admin \u203a Updates",
    highlights: [
      {
        kind: "feature",
        text: "When the image for the version you already run has been rebuilt (for example a plugin-only release), Admin \u203a Updates now says so and offers Reinstall, with the same safety checks as an upgrade. Before, such a release stayed invisible until the next core version.",
      },
    ],
  },
  {
    version: "2.465.1",
    date: "2026-10-24",
    title: "Plugin versions recorded with each release",
    highlights: [
      {
        kind: "improvement",
        text: "Each release now records the exact released version of every bundled plugin alongside its pinned commit, so it is clear which plugin versions a Cosmos release contains.",
      },
    ],
  },
  {
    version: "2.465.0",
    date: "2026-10-24",
    title: "Workflows you can design per project",
    highlights: [
      {
        kind: "feature",
        text: "Each project can now have its own workflows: choose which moves are allowed, who may make them, what a move asks for, what it checks and what it does (Project settings \u2192 Workflows). Workflows are edited as drafts with a live diagram and a simulator, published as versions you can restore, and can be saved as organization templates. When a new version drops a status, Cosmos asks where its items go and moves them in the background. A full column with a hard WIP limit now refuses moves from anywhere: the detail panel, bulk edits, the API and the assistant.",
      },
    ],
  },
  {
    version: "2.464.6",
    date: "2026-10-24",
    title: "Clearer structure for screen readers",
    highlights: [
      {
        kind: "fix",
        text: "The notification badge is easier to read in both themes. Settings pages and project boards use heading levels in order, and the navigation areas have names, so screen-reader users can move around the app more easily.",
      },
    ],
  },
  {
    version: "2.464.5",
    date: "2026-10-24",
    title: "Security: assignees must be in your organization",
    highlights: [
      {
        kind: "fix",
        text: "Work items can no longer be assigned to people outside their organization, or to people who have left it or been deactivated. Assigning an unknown person now gives a clear error instead of a server error.",
      },
    ],
  },
  {
    version: "2.464.4",
    date: "2026-10-24",
    title: "Updates reach the deployed app again",
    highlights: [
      {
        kind: "fix",
        text: "The build that produces the deployed app was failing after the new status model landed. It builds again, so the releases since 2.455.0 can now be installed from Admin > Updates.",
      },
    ],
  },
  {
    version: "2.464.3",
    date: "2026-10-24",
    title: "Internal: faster type checking",
    highlights: [
      {
        kind: "improvement",
        text: "Internal: type checking uses about 0.6 GB less memory and runs about 15 seconds faster. No visible change.",
      },
    ],
  },
  {
    version: "2.464.2",
    date: "2026-10-24",
    title: "Easier to use with a keyboard and screen reader",
    highlights: [
      {
        kind: "fix",
        text: "On the Outlook invitations panel and the Outlook disconnect choice, keyboard focus now lands on the right place after each step instead of jumping to the top of the page. Alerts there, and the text of pop-up notices everywhere, now meet contrast standards in light and dark themes. The Teams sign-in tab has proper page structure for screen readers.",
      },
    ],
  },
  {
    version: "2.464.1",
    date: "2026-10-24",
    title: "Dependency updates",
    highlights: [
      {
        kind: "improvement",
        text: "Routine updates to 46 libraries the app is built on, including the text editor, the dialog and menu components, and the AI client. No visible change is expected.",
      },
    ],
  },
  {
    version: "2.464.0",
    date: "2026-10-24",
    title: "Workflow transitions",
    highlights: [
      {
        kind: "feature",
        text: "Moving an item to a new status now goes through its project's workflow. A transition can ask for details first, such as a resolution or a required field, and admins with the new workflow permissions can override a blocked move, which is recorded in the audit log. Projects without a custom workflow behave as before.",
      },
    ],
  },
  {
    version: "2.463.3",
    date: "2026-10-24",
    title: "Internal: tidy the seed scripts",
    highlights: [
      {
        kind: "improvement",
        text: "Internal: the database seed scripts share one environment loader and drop a no-op legacy step. No visible change.",
      },
    ],
  },
  {
    version: "2.463.2",
    date: "2026-10-24",
    title: "Internal: tidy project-management exports",
    highlights: [
      {
        kind: "improvement",
        text: "Internal: removes unused exports from the project-management code, and staffing no longer loads more member data than it shows. No visible change.",
      },
    ],
  },
  {
    version: "2.463.1",
    date: "2026-10-24",
    title: "Internal: tidy the update checker",
    highlights: [
      {
        kind: "improvement",
        text: "Internal: removes dead code from the update checker and pins how it pairs app and migration images. No visible change.",
      },
    ],
  },
  {
    version: "2.463.0",
    date: "2026-10-24",
    title: "Work-item reads in the public API",
    highlights: [
      {
        kind: "feature",
        text: "The public API now documents reading work items: listing a project's items, an item's detail, its comments and its filter facets, with typed contracts. An item you can't read answers the same as one that doesn't exist, and only comments everyone may read are returned.",
      },
    ],
  },
  {
    version: "2.462.1",
    date: "2026-10-24",
    title: "Notices show on every page",
    highlights: [
      {
        kind: "fix",
        text: "Pop-up notices, including the one asking you to reload after an update, now appear on every page, not only inside the main workspace.",
      },
    ],
  },
  {
    version: "2.462.0",
    date: "2026-10-24",
    title: "Work-item links in the public API",
    highlights: [
      {
        kind: "feature",
        text: "The public API now documents the work-item links endpoints, with typed contracts, so integrations can list, create and remove links between items with the same permission checks as the app.",
      },
    ],
  },
  {
    version: "2.461.2",
    date: "2026-10-24",
    title: "The installed app keeps its identity",
    highlights: [
      {
        kind: "fix",
        text: "The web-app manifest now has a stable id, so an installed Cosmos app is recognised as the same app after an update instead of looking like a new one.",
      },
    ],
  },
  {
    version: "2.461.1",
    date: "2026-10-24",
    title: "Time tracking always opens on your own week",
    highlights: [
      {
        kind: "fix",
        text: "The time tracker's first load now asks only for your own entries and timesheet, even when the people list is slow or fails to load. Before, someone allowed to see everyone's time could briefly get the whole organization's entries in their week view and in Export CSV.",
      },
    ],
  },
  {
    version: "2.461.0",
    date: "2026-10-24",
    title: "Send real Outlook invitations from a meeting",
    highlights: [
      {
        kind: "feature",
        text: "A meeting's organizer can now send real Outlook invitations from their own mailbox. Cosmos keeps them up to date when the meeting changes and cancels them when it's stopped, cancelled or becomes restricted. Attendees outside your organization's domains are flagged before anything is sent.",
      },
    ],
  },
  {
    version: "2.460.7",
    date: "2026-10-24",
    title: "Issues search updates the address bar instantly",
    highlights: [
      {
        kind: "fix",
        text: "Running a query on the Issues page updates the URL and results immediately instead of waiting on a server round trip.",
      },
    ],
  },
  {
    version: "2.460.6",
    date: "2026-10-24",
    title: "API keys stay within their projects in the document library",
    highlights: [
      {
        kind: "fix",
        text: "An API key limited to certain projects now lists and downloads documents only from those projects.",
      },
    ],
  },
  {
    version: "2.460.5",
    date: "2026-10-24",
    title: "Install Cosmos as an app in Edge and Chrome",
    highlights: [
      {
        kind: "fix",
        text: "Edge and Chrome now offer to install Cosmos as an app: the app manifest is linked from the page head, where those browsers look for it.",
      },
    ],
  },
  {
    version: "2.460.4",
    date: "2026-10-24",
    title: "New boards start with columns",
    highlights: [
      {
        kind: "fix",
        text: "A Kanban or Scrum board created from Issues' \"Save as board\" (or the board form) now starts with the project's columns, or the defaults, instead of empty.",
      },
    ],
  },
  {
    version: "2.460.3",
    date: "2026-10-24",
    title: "API keys can't act beyond their scopes",
    highlights: [
      {
        kind: "fix",
        text: "API keys can no longer edit comments, saved views, retrospectives or other people's time, create calendar feed links, use chat, or read others' private filters unless their scopes allow it. The Teams digest now needs an integration manager, or a key with rules:run and read, and posts at most once an hour.",
      },
    ],
  },
  {
    version: "2.460.2",
    date: "2026-10-24",
    title: "Marked feedback comments are re-checked on a schedule",
    highlights: [
      {
        kind: "fix",
        text: "If a lowered marking ceiling couldn't immediately hide affected feedback comments and their notifications, a background job now finishes the job within 15 minutes.",
      },
    ],
  },
  {
    version: "2.460.1",
    date: "2026-10-24",
    title: "More reliable test fixtures",
    highlights: [
      {
        kind: "fix",
        text: "Internal: test fixtures now allocate ticket numbers the same race-safe way the app does, removing an intermittent test failure. No change to the app's behaviour.",
      },
    ],
  },
  {
    version: "2.460.0",
    date: "2026-10-24",
    title: "Follow feedback and merge duplicates",
    highlights: [
      {
        kind: "feature",
        text: "Follow a feedback item to hear about new comments and status changes; you follow automatically when you post, vote, comment or are mentioned, and unfollowing sticks. Staff can merge a duplicate into another request, moving its votes and followers, and undo the merge exactly.",
      },
    ],
  },
  {
    version: "2.459.0",
    date: "2026-10-24",
    title: "Per-operation API key scopes",
    highlights: [
      {
        kind: "feature",
        text: "API keys are now checked against the scopes each operation needs, and new scopes let you mint narrower keys (time, audit, planning, deletes). Keys with only rules:run or members:read can no longer list members or edit saved views, and read-only keys can no longer save, star or unstar saved views; re-mint with items:write if you relied on that.",
      },
    ],
  },
  {
    version: "2.458.0",
    date: "2026-10-24",
    title: "Cosmos tabs in Microsoft Teams",
    highlights: [
      {
        kind: "feature",
        text: "Add Cosmos to a Teams channel or your personal Teams app to see your assigned work and a project's items without leaving Teams. Sign-in uses your Microsoft account, linked through Outlook Calendar; an admin grants consent once.",
      },
    ],
  },
  {
    version: "2.457.0",
    date: "2026-10-24",
    title: "API reference: OKRs, goals, KPIs, time and audit",
    highlights: [
      {
        kind: "feature",
        text: "The API reference now covers OKRs, goals, KPIs, time entries and the audit log. Editing a time entry no longer shows its billing rate to someone without finance access.",
      },
    ],
  },
  {
    version: "2.456.1",
    date: "2026-10-24",
    title: "Tighter access checks in chat and assistant search",
    highlights: [
      {
        kind: "fix",
        text: "The assistant's search now respects project access policies for admins, and API keys can no longer post, edit, pin or react in chat.",
      },
    ],
  },
  {
    version: "2.456.0",
    date: "2026-10-24",
    title: "Project statuses",
    highlights: [
      {
        kind: "feature",
        text: "Each project can now define its own workflow statuses, each mapped to a category (to do, in progress, done). Board columns follow the status categories, and every status change is recorded consistently.",
      },
    ],
  },
  {
    version: "2.455.0",
    date: "2026-10-24",
    title: "CUI markings on feedback comments",
    highlights: [
      {
        kind: "feature",
        text: "For government organizations, staff can mark a feedback comment CUI. Marked comments stay internal unless the organization is cleared for them, and lowering the clearance hides them again automatically.",
      },
    ],
  },
  {
    version: "2.454.2",
    date: "2026-10-24",
    title: "API keys respect their scopes",
    highlights: [
      {
        kind: "fix",
        text: "API keys now respect their scopes for project planning changes, boards, team and member management, files and chat channel administration, whatever the role of the person who created the key.",
      },
    ],
  },
  {
    version: "2.454.1",
    date: "2026-10-24",
    title: "Safer web page reading in the assistant",
    highlights: [
      {
        kind: "fix",
        text: "When the assistant reads a web page, encoded markup is now cleaned out properly instead of being turned back into tags.",
      },
    ],
  },
  {
    version: "2.454.0",
    date: "2026-10-24",
    title: "More of the API on contracts",
    highlights: [
      {
        kind: "improvement",
        text: "For API clients: projects, intervals, milestones, labels, custom fields and members now return standard problem+json errors, the members list can be paged (send limit or cursor), and member email addresses are returned only to API keys with the new members:read scope.",
      },
    ],
  },
  {
    version: "2.453.0",
    date: "2026-10-24",
    title: "Team voice in feedback",
    highlights: [
      {
        kind: "feature",
        text: "Staff can now add internal notes to feedback that only staff see, pin an official response at the top of the discussion, filter between public and internal comments, and switch a comment between the two.",
      },
    ],
  },
  {
    version: "2.452.0",
    date: "2026-10-23",
    title: "Shared saved filters",
    highlights: [
      {
        kind: "feature",
        text: "With the query language on, share a saved filter with a team, a project or the whole organization, add co-editors, star filters into the sidebar, and see when you've changed the filter you loaded. Shared filters never reveal projects or people you can't see.",
      },
    ],
  },
  {
    version: "2.451.0",
    date: "2026-10-23",
    title: "Cosmos for Teams",
    highlights: [
      {
        kind: "feature",
        text: "Use Cosmos from Microsoft Teams: search work items, preview links in chat, and create a work item from a Teams message, all with your own Cosmos permissions.",
      },
    ],
  },
  {
    version: "2.450.0",
    date: "2026-10-23",
    title: "Projects API: paging and standard errors",
    highlights: [
      {
        kind: "improvement",
        text: "For API clients: the projects list can now be paged (send limit or cursor; without them you still get the full list), unknown query parameters are ignored, and errors come back as standard problem+json.",
      },
    ],
  },
  {
    version: "2.449.1",
    date: "2026-10-23",
    title: "Consistent work item updates",
    highlights: [
      {
        kind: "fix",
        text: "Bulk edits now work like editing each item, recording actual dates and history, and a custom-named Done column (such as \"Shipped\") counts as done in sprint completion, reviews and reports. Changes made by the assistant appear in an item's history and update open boards live.",
      },
    ],
  },
  {
    version: "2.449.0",
    date: "2026-10-23",
    title: "Feedback discussions",
    highlights: [
      {
        kind: "feature",
        text: "Feedback threads now notify you when someone mentions you or replies to your comment.",
      },
    ],
  },
  {
    version: "2.448.0",
    date: "2026-10-23",
    title: "Query language editor (beta)",
    highlights: [
      {
        kind: "feature",
        text: "Organisations can turn on the Cosmos Query Language in Settings \u2192 Organization, then search Issues with queries like assignee = me AND priority IN (HIGH, CRITICAL), with suggestions as you type and shareable links.",
      },
    ],
  },
  {
    version: "2.447.1",
    date: "2026-10-23",
    title: "Outlook sync recognises your calendar",
    highlights: [
      {
        kind: "fix",
        text: "Outlook calendar sync now recognises its Cosmos calendar when your sign-in name differs from your email address, so reconnecting no longer creates extra calendars.",
      },
    ],
  },
  {
    version: "2.447.0",
    date: "2026-10-23",
    title: "Outlook calendar sync",
    highlights: [
      {
        kind: "feature",
        text: "Connect Outlook Calendar and your Cosmos meetings appear in a Cosmos calendar in Outlook. Changes stay in sync both ways, and your own calendars are never touched.",
      },
    ],
  },
  {
    version: "2.446.1",
    date: "2026-10-23",
    title: "Faster team lookups in the assistant",
    highlights: [
      {
        kind: "fix",
        text: "Asking the assistant about your org's teams now takes one step instead of checking each project in turn.",
      },
    ],
  },
  {
    version: "2.446.0",
    date: "2026-10-23",
    title: "Open feedback from a link",
    highlights: [
      {
        kind: "feature",
        text: "Notifications and shared links now open the exact feedback item, even if it isn't near the top of the list.",
      },
    ],
  },
  {
    version: "2.445.0",
    date: "2026-10-23",
    title: "Query language groundwork",
    highlights: [
      {
        kind: "feature",
        text: "Groundwork for the Cosmos Query Language: a Jira-style query language for work items (assignee = me AND priority IN (HIGH, CRITICAL) ORDER BY due), available through the API to organisations that switch it on. The editor and saved filters follow.",
      },
    ],
  },
  {
    version: "2.444.1",
    date: "2026-10-23",
    title: "Connector tools check your permissions",
    highlights: [
      {
        kind: "fix",
        text: "Security fix: connector tools (email, Slack, Jira, calendar, GitHub) now require assistant access, and anything that sends or changes data outside Cosmos can't be done with an API key.",
      },
    ],
  },
  {
    version: "2.444.0",
    date: "2026-10-23",
    title: "API errors you can act on",
    highlights: [
      {
        kind: "feature",
        text: "API errors now come back in a standard format (RFC 9457 problem+json) with a request ID you can quote to support, and every response carries an X-Request-Id header.",
      },
    ],
  },
  {
    version: "2.443.2",
    date: "2026-10-23",
    title: "Background job runner",
    highlights: [
      {
        kind: "fix",
        text: "Behind the scenes: periodic background work now runs on exactly one server at a time, with automatic failover. It's groundwork for calendar sync and automations.",
      },
    ],
  },
  {
    version: "2.443.1",
    date: "2026-10-23",
    title: "Assistant tools respect API key limits",
    highlights: [
      {
        kind: "fix",
        text: "Security fix: the assistant's tools now act with exactly the permissions you signed in with, so an API key's scope and project limit also bind on anything the assistant does.",
      },
    ],
  },
  {
    version: "2.443.0",
    date: "2026-10-23",
    title: "Sprints fill in empty dates",
    highlights: [
      {
        kind: "feature",
        text: "Picking a sprint or interval on an issue now fills in its planned start and end dates when they're empty, and leaves dates you've already set alone.",
      },
    ],
  },
  {
    version: "2.442.0",
    date: "2026-10-23",
    title: "Connect your Outlook calendar",
    highlights: [
      {
        kind: "feature",
        text: "Each person can connect their own Microsoft 365 account, once an admin has approved the app, so Cosmos can work with their Outlook calendar.",
      },
    ],
  },
  {
    version: "2.441.1",
    date: "2026-10-23",
    title: "Stuck installs no longer block updates",
    highlights: [
      {
        kind: "fix",
        text: "An install whose installer stopped responding no longer blocks every later install: it's marked abandoned after 30 minutes without a heartbeat, and a new install can start.",
      },
    ],
  },
  {
    version: "2.441.0",
    date: "2026-10-23",
    title: "Split an issue per assignee",
    highlights: [
      {
        kind: "feature",
        text: "An issue with several assignees can now be split into one linked copy per extra assignee, with the same fields and parent, from the issue's actions menu.",
      },
    ],
  },
  {
    version: "2.440.0",
    date: "2026-10-23",
    title: "Ask the assistant about your team's work",
    highlights: [
      {
        kind: "feature",
        text: "The assistant can now list your teams and filter work items by team, so you can ask things like \"what's my team working on this sprint?\"",
      },
    ],
  },
  {
    version: "2.439.12",
    date: "2026-10-23",
    title: "PM Dashboard in the sidebar",
    highlights: [
      {
        kind: "fix",
        text: "The PM Dashboard portfolio roll-up is now in the sidebar, and shows only the projects you can see; the old full-page assistant now opens the home page (use the assistant drawer).",
      },
    ],
  },
  {
    version: "2.439.11",
    date: "2026-10-23",
    title: "Clear message when Claude isn't connected",
    highlights: [
      {
        kind: "fix",
        text: "When Claude isn't connected, AI features now tell you so and point you to Settings \u2192 AI / Model, instead of showing a confusing API-key error.",
      },
    ],
  },
  {
    version: "2.439.10",
    date: "2026-10-23",
    title: "Bots only use the tools they're given",
    highlights: [
      {
        kind: "fix",
        text: "Security fix: read-only chat bots, the note-taker and meeting summaries can no longer send email, post to Slack or Jira, or write to calendars, and the assistant refuses any tool it wasn't offered in that conversation.",
      },
    ],
  },
  {
    version: "2.439.9",
    date: "2026-10-23",
    title: "Saved boards keep their filter",
    highlights: [
      {
        kind: "fix",
        text: "A board saved from the Issues view now shows only the issues that matched your filters when you saved it, instead of every issue in the project.",
      },
    ],
  },
  {
    version: "2.439.8",
    date: "2026-10-23",
    title: "Classified exports are marked and gated",
    highlights: [
      {
        kind: "fix",
        text: "Issues CSV exports in government workspaces now include each item's classification, carry a CUI banner when they contain controlled information, and require the Org export permission for that data.",
      },
    ],
  },
  {
    version: "2.439.7",
    date: "2026-10-23",
    title: "Search filters in API requests",
    highlights: [
      {
        kind: "fix",
        text: "Searching work items through the API now honours the archived, id and \"watching\" filters in a POST body, and rejects filter keys it doesn't recognise instead of ignoring them.",
      },
    ],
  },
  {
    version: "2.439.6",
    date: "2026-10-23",
    title: "Saved views respect project access",
    highlights: [
      {
        kind: "fix",
        text: "Shared saved views that mention a project you can't access no longer appear in your saved-views list.",
      },
    ],
  },
  {
    version: "2.439.5",
    date: "2026-10-23",
    title: "Updates never throw away what you're typing",
    highlights: [
      {
        kind: "fix",
        text: "When Cosmos is updated while you're filling in a form, writing a comment or have a dialog open, it no longer reloads the page under you. A message tells you a new version is ready, with a Reload button for when you've finished.",
      },
    ],
  },
  {
    version: "2.439.4",
    date: "2026-10-23",
    title: "Feedback details are shown only to the right people",
    highlights: [
      {
        kind: "fix",
        text: "Security fix: the Feedback board no longer sends every member the diagnostic details captured with bug reports, the automated triage notes, or other people's email addresses. Staff who triage feedback still see everything; reporters still see their own email.",
      },
    ],
  },
  {
    version: "2.439.3",
    date: "2026-10-23",
    title: "Issue details fit on a laptop screen",
    highlights: [
      {
        kind: "fix",
        text: "The action buttons at the top of an issue's details now wrap onto a second line when space is tight, so Delete is no longer cut off at the edge on laptop-sized screens.",
      },
    ],
  },
  {
    version: "2.439.2",
    date: "2026-10-23",
    title: "Cards drop where you point",
    highlights: [
      {
        kind: "fix",
        text: "Dragging a card onto a Kanban board now lands it in the column under your pointer. Before, dropping into an empty or short column, such as an empty Backlog or Review, could miss or land in the column next to it.",
      },
    ],
  },
  {
    version: "2.439.1",
    date: "2026-10-22",
    title: "Sign-in pages render their title reliably",
    highlights: [
      {
        kind: "fix",
        text: "Internal fix: the sign-in and password-reset pages no longer trigger a page-metadata error during development, which could leave a page briefly without its title.",
      },
    ],
  },
  {
    version: "2.439.0",
    date: "2026-10-22",
    title: "Subscribe to your work in Outlook, Google or Apple Calendar",
    highlights: [
      {
        kind: "feature",
        text: "Once an org admin turns on calendar feeds, you can create a private calendar link under Settings and subscribe to it from Outlook, Google Calendar or Apple Calendar. It shows your dated work items, the meetings you attend and your sprints and PIs, and you choose which. Treat the link like a password: it can be revoked at any time, it always reflects your current access, and anything classified appears only as busy.",
      },
    ],
  },
  {
    version: "2.438.0",
    date: "2026-10-22",
    title: "Merge duplicate tickets",
    highlights: [
      {
        kind: "feature",
        text: "When two tickets turn out to be the same work, merge the duplicate into the one you keep. The kept ticket keeps everything it already has and fills its empty fields from the duplicate; comments, time entries, sub-items, attachments, links and watchers all move across, so nothing is lost. The duplicate stays as Cancelled (Merged) with a link to where the work went, so old links still make sense.",
      },
    ],
  },
  {
    version: "2.437.0",
    date: "2026-10-22",
    title: "Cancel work with a reason",
    highlights: [
      {
        kind: "feature",
        text: "Work that's no longer needed can now be cancelled instead of deleted or marked done: pick Overcome by events, or Other with a short note. Cancelled is its own status, so abandoned work is never counted as delivered, and the reason is shown on the item and in its history. Projects that don't have a Cancelled status get one the first time something is cancelled; new projects include it.",
      },
    ],
  },
  {
    version: "2.436.0",
    date: "2026-10-22",
    title: "See whether automatic updates are working",
    highlights: [
      {
        kind: "feature",
        text: "Admin > Updates now shows whether automatic installs are actually happening: up to date, installed, waiting for you, a new version on its way, or failing and why, with when the installer last checked in. If the installer goes quiet, the page says so. The registry Cosmos checks for new versions can also be set on the page: repository, tag suffix and login, with the password stored encrypted and never shown again. Settings are tested before they're saved, and anything left blank falls back to the server's configuration.",
      },
    ],
  },
  {
    version: "2.435.0",
    date: "2026-10-22",
    title: "Give work to a team before anyone picks it up",
    highlights: [
      {
        kind: "feature",
        text: "A work item can now belong to a team, separately from who it's assigned to, so a story can sit with a team before anyone on it picks it up. Set the team when you create an item or from its details; the board's team filter and lanes use it, falling back to the assignee's team when none is set. Deleting a team leaves its work in place.",
      },
    ],
  },
  {
    version: "2.434.0",
    date: "2026-10-22",
    title: "Stories and Features join a sprint or PI",
    highlights: [
      {
        kind: "feature",
        text: "In a project that plans in sprints or Program Increments, a Story or Feature now needs an interval before it can be created, so none fall out of the sprint and PI views unnoticed. The create form marks the Interval as required and explains why; the assistant follows the same rule. Other types, and projects without intervals, are unchanged.",
      },
    ],
  },
  {
    version: "2.433.0",
    date: "2026-10-22",
    title: "Write a ticket in three prompted sections",
    highlights: [
      {
        kind: "feature",
        text: "New tickets now prompt for a Description, Acceptance criteria and a Definition of done, each with an example to follow. It's still saved as one description, so everything that shows it keeps working. Prefer to write freely? Switch to Plain text and Cosmos remembers that next time; anything you've typed carries across when you switch.",
      },
    ],
  },
  {
    version: "2.432.0",
    date: "2026-10-22",
    title: "Sprints grouped by Program Increment",
    highlights: [
      {
        kind: "feature",
        text: "The sprint row on a sprint board now groups sprints under their Program Increment. Past PIs start collapsed and open with one click, and a sprint from a past PI is marked as such, so you don't edit old work by mistake.",
      },
    ],
  },
  {
    version: "2.431.1",
    date: "2026-10-22",
    title: "One delete confirmation everywhere",
    highlights: [
      {
        kind: "improvement",
        text: "Internal tidy-up: deleting a work item from a card, its detail panel or a backlog row now uses one shared confirmation, so the wording and behaviour stay the same everywhere.",
      },
    ],
  },
  {
    version: "2.431.0",
    date: "2026-10-22",
    title: "Right-click a board to add an issue",
    highlights: [
      {
        kind: "feature",
        text: "Right-click a board to add an issue right where you are: on a column it starts in that column, on a calendar day it's planned for that day, and anywhere else on the board it opens the usual new-issue form.",
      },
    ],
  },
  {
    version: "2.430.2",
    date: "2026-10-22",
    title: "The assistant bubble moves out of the way",
    highlights: [
      {
        kind: "fix",
        text: "The floating assistant button now steps aside when it would cover a button or link at the bottom of the page, so you can always reach what's underneath it.",
      },
    ],
  },
  {
    version: "2.430.1",
    date: "2026-10-22",
    title: "Developer tooling matches the framework version",
    highlights: [
      {
        kind: "improvement",
        text: "Internal only, with no effect on any screen: the code checker and bundle analyzer now match the framework version Cosmos runs on.",
      },
    ],
  },
  {
    version: "2.430.0",
    date: "2026-10-22",
    title: "Handle one notification at a time",
    highlights: [
      {
        kind: "feature",
        text: "Each notification in your inbox now has its own buttons to mark it read or unread, or to clear it, so you no longer have to mark everything read at once.",
      },
    ],
  },
  {
    version: "2.429.0",
    date: "2026-10-22",
    title: "Open and delete from a backlog row",
    highlights: [
      {
        kind: "feature",
        text: "A backlog row's menu now has Open and Delete, with a confirmation before anything is deleted. The menu also only offers what you're allowed to do: changing an item needs edit rights, and deleting it needs delete rights.",
      },
    ],
  },
  {
    version: "2.428.0",
    date: "2026-10-22",
    title: "Export your time entries",
    highlights: [
      {
        kind: "feature",
        text: "Time Tracking can now export the entries you're viewing to a spreadsheet: date, hours, project, CLIN, description, billable and status, with names rather than internal ids.",
      },
    ],
  },
  {
    version: "2.427.10",
    date: "2026-10-22",
    title: "The assistant can find an epic's child tickets",
    highlights: [
      {
        kind: "improvement",
        text: "Ask the assistant about an epic and it can now list the tickets underneath it, and tell you which epic a ticket belongs to.",
      },
    ],
  },
  {
    version: "2.427.9",
    date: "2026-10-22",
    title: "On a phone, the menu closes when you pick a page",
    highlights: [
      {
        kind: "fix",
        text: "On a phone, the menu now closes when you tap a link, so you land on the page you picked instead of behind the menu.",
      },
    ],
  },
  {
    version: "2.427.8",
    date: "2026-10-22",
    title: "Exported spreadsheets can't run hidden formulas",
    highlights: [
      {
        kind: "fix",
        text: "Security fix: when exported data is opened in Excel, Sheets or LibreOffice, text that someone typed starting with =, +, - or @ now shows as plain text instead of running as a formula. This covers every CSV export, including audit logs. Numbers, including negative ones, are unaffected.",
      },
    ],
  },
  {
    version: "2.427.7",
    date: "2026-10-22",
    title: "Browser extensions no longer trigger crash reports",
    highlights: [
      {
        kind: "fix",
        text: "A browser extension such as a crypto wallet failing in the background no longer brings up Cosmos's \"Something went wrong\" prompt or files a bug report. Problems in Cosmos itself are still reported as before.",
      },
    ],
  },
  {
    version: "2.427.6",
    date: "2026-10-22",
    title: "The assistant's answers stream smoothly after it looks something up",
    highlights: [
      {
        kind: "fix",
        text: "When the assistant looks something up before answering, its reply now streams in smoothly. Before, it could stall, then appear mid-sentence. What it said while looking (\"Let me look that up.\") also stays in the reply instead of disappearing when the answer arrives, in the assistant panel and in chat channels alike.",
      },
    ],
  },
  {
    version: "2.427.5",
    date: "2026-10-22",
    title: "An expired Claude connection says so",
    highlights: [
      {
        kind: "fix",
        text: "When a Claude connection expires and can't be renewed, the assistant stops trying to use it and falls back to your organization's connection. Settings now marks it Expired with a button to connect again, instead of showing it as Connected.",
      },
    ],
  },
  {
    version: "2.427.4",
    date: "2026-10-22",
    title: "Pages fade between each other again",
    highlights: [
      {
        kind: "fix",
        text: "Moving between pages now cross-fades smoothly, as it was meant to. The fade had quietly stopped working after an update to the underlying framework, so every page change was an abrupt swap.",
      },
    ],
  },
  {
    version: "2.427.3",
    date: "2026-10-22",
    title: "Members can remove their own draft time entries",
    highlights: [
      {
        kind: "fix",
        text: "Members can now remove their own draft time entries. Until now, Remove always failed with \"Couldn't remove the time entry.\" Submitted entries and other people's entries still can't be removed by members, and a removed entry is kept in the audit trail with the reason given.",
      },
    ],
  },
  {
    version: "2.427.2",
    date: "2026-10-22",
    title: "Security updates to the web framework",
    highlights: [
      {
        kind: "improvement",
        text: "Cosmos now runs on updated versions of the framework that serves its pages and of its database layer. The framework update closes two critical security holes in the version we were on, and the database update fixes a rare case where one request's work could be saved as part of another's. Nothing changes on any screen.",
      },
    ],
  },
  {
    version: "2.426.1",
    date: "2026-10-08",
    title: "Housekeeping: tidying up the project exports",
    highlights: [
      {
        kind: "improvement",
        text: "Internal only, with no effect on any screen. The code behind the project spreadsheet exports has been cleared of unused options and bookkeeping that nothing read, including a comment that had drifted onto the wrong function and described something it did not do. Every tracker export produces exactly the same spreadsheet as before.",
      },
    ],
  },
  {
    version: "2.427.1",
    date: "2026-10-19",
    title: "Every assignee shows on the workload chart",
    highlights: [
      {
        kind: "fix",
        text: "The Assignee Workload chart on the Sprint Health board now labels every person, not just every other one. Previously, when the chart had many assignees, the names were hidden on alternate bars, so you could not tell whose bar was whose.",
      },
    ],
  },
  {
    version: "2.427.0",
    date: "2026-10-05",
    title: "Removing someone keeps their history",
    highlights: [
      {
        kind: "fix",
        text: "Removing someone from the organisation no longer takes their history with them. Their comments, the tickets they were assigned, the work they filed and the mentions of them in older notes all stay exactly where they are, still showing their name rather than decaying into a bare identifier. Removing someone still ends their access immediately \u2014 that part is unchanged \u2014 and they are no longer offered when you assign work or @-mention somebody, because they belong to the record now rather than the roster.",
      },
      {
        kind: "improvement",
        text: "Re-adding someone you removed brings back the person you removed rather than starting a blank one, so their place on project teams and their work roles return with them. You still choose the role as you re-add them, so nothing is restored behind your back.",
      },
      {
        kind: "improvement",
        text: "A full organisation export now includes people who have since been removed, marked as such, so an export agrees with the history it is exported alongside.",
      },
    ],
  },
  {
    version: "2.426.0",
    date: "2026-10-05",
    title: "Choose who can see a file",
    highlights: [
      {
        kind: "feature",
        text: "A file is visible to whoever can see the job it is filed on \u2014 that has not changed, and every file you already have stays exactly as it was. What is new is that whoever uploaded a file can narrow it: switch it to \u201conly people I choose\u201d and name them. A restricted file disappears from the library for everyone else rather than merely refusing to download, because a file name is often the part worth keeping quiet. Organisation administrators can still see it, and the screen says so plainly rather than implying otherwise.",
      },
    ],
  },
  {
    version: "2.425.0",
    date: "2026-10-02",
    title: "Rename, delete and talk about a file",
    highlights: [
      {
        kind: "feature",
        text: "Whoever uploaded a file can now rename it or remove it without having to find a project manager first \u2014 and a project manager can still do either on any file in their project. The stored file name itself never changes, only the name you see, so renaming can never alter how a file opens.",
      },
      {
        kind: "feature",
        text: "Files can be discussed. Anyone who can see a file can leave a note on it, which is the point: being able to say what is wrong with a drawing should not require permission to change the drawing. You can delete your own notes, and whoever looks after the file can remove any of them.",
      },
      {
        kind: "improvement",
        text: "An attachment can be taken off a ticket from the Files screen as well as from the ticket, which is where you are when you notice it is on the wrong one. Either way the file stays in the project\u2019s files.",
      },
    ],
  },
  {
    version: "2.424.0",
    date: "2026-10-01",
    title: "Housekeeping: a goal\u2019s owner is a person, and one dead table removed",
    highlights: [
      {
        kind: "improvement",
        text: "Internal only, with no effect on any screen. A goal\u2019s owner is now defined as a person rather than possibly a team, which settles the last open question in the data-migration tooling\u2019s record of who is who. An unused table left over from an earlier import \u2014 a second, emptier idea of a file attachment that no part of the product ever used \u2014 has been removed now that attaching files to a ticket works properly.",
      },
    ],
  },
  {
    version: "2.423.0",
    date: "2026-10-01",
    title: "Housekeeping: a safety check that only worked in one place",
    highlights: [
      {
        kind: "fix",
        text: "Internal only, with no effect on any screen. One of the checks that protects the open-source core now gives the same answer on a developer\u2019s machine as it does on the build server. It had been reading files that are rewritten during a build, so locally it reported three problems that do not exist and could not be fixed.",
      },
    ],
  },
  {
    version: "2.422.0",
    date: "2026-10-01",
    title: "Attach files to a ticket, and see who added what",
    highlights: [
      {
        kind: "feature",
        text: "An issue or ticket can carry files now \u2014 a photograph, a mark-up, a supplier quote \u2014 attached straight from the item itself. An attachment is a real file in the library rather than a copy kept somewhere else, so it also appears under that project\u2019s files and can be searched for there. Taking a file off a ticket detaches it and leaves it in the project\u2019s files: removing the wrong attachment no longer risks losing the file.",
      },
      {
        kind: "improvement",
        text: "Files now say who added them. The library lists an \u201cAdded by\u201d column beside the date, each attachment names the person who attached it, and uploading, attaching, detaching or deleting a file is recorded in the audit log \u2014 deletions keep the filename and the original uploader, because a record saying only that something was removed cannot answer what it was.",
      },
    ],
  },
  {
    version: "2.421.0",
    date: "2026-10-01",
    title: "Housekeeping: the migration tooling knows who is who, part three",
    highlights: [
      {
        kind: "fix",
        text: "Internal only, with no effect on any screen. The check that keeps the data-migration tooling\u2019s register of person references complete was blind to two shapes of column name, and so had been missing one. Both are now covered and the register is complete but for one entry that is waiting on a product decision.",
      },
    ],
  },
  {
    version: "2.420.0",
    date: "2026-10-01",
    title: "Files opens what it stores",
    highlights: [
      {
        kind: "improvement",
        text: "A file in the library now opens in the browser wherever a browser can show it. Video and audio play in the page rather than downloading. Notes, a spreadsheet exported as CSV, configuration, logs and source files read as text \u2014 including the many files a browser uploads without saying what they are, which until now all came back as downloads regardless of what they held. A saved web page or a drawing opens too, in a sandbox: it can be looked at without being allowed to run anything.",
      },
    ],
  },
  {
    version: "2.419.0",
    date: "2026-10-01",
    title: "Files accepts the things a practice actually keeps",
    highlights: [
      {
        kind: "fix",
        text: "Uploading anything to Files failed. Two faults sat on top of each other: the library only accepted five document formats, turning away a site photograph, a fee spreadsheet exported as CSV, a scanned certificate or a drawing as an \u201cunsupported file type\u201d \u2014 and underneath that, the place files are written to could not be created at all, so even an accepted format failed. Both are fixed. Files now takes anything that is not a program, reads the formats it knows how to read, and simply stores the rest.",
      },
    ],
  },
  {
    version: "2.418.0",
    date: "2026-10-01",
    title: "Housekeeping: the migration tooling knows who is who, part two",
    highlights: [
      {
        kind: "fix",
        text: "Nothing changes on screen. Thirteen more columns that record which person did something \u2014 who raised a bill, who approved an invoice, who voided an hour \u2014 were invisible to the checks that run when an organisation\u2019s data is moved between installations. They are registered now, leaving nine that nothing in the application writes.",
      },
    ],
  },
  {
    version: "2.417.0",
    date: "2026-10-01",
    title: "Builds stopped running out of memory",
    highlights: [
      {
        kind: "fix",
        text: "Nothing changes in the product. Releases had started failing about half the time while checking their own types, because the platform has grown enough this week to exceed a memory limit set some time ago. The limit is higher now.",
      },
    ],
  },
  {
    version: "2.416.0",
    date: "2026-10-01",
    title: "The record of who attributed an hour now means something",
    highlights: [
      {
        kind: "fix",
        text: "Nothing changes on screen. When an hour is attributed to a project phase, the platform records whether a person decided that or something inferred it \u2014 which matters a year later when somebody asks how a margin was arrived at. On one workspace every one of those records named a user that does not exist, so the distinction had quietly stopped existing. Those are now recorded as \u201cnot a person\u201d, which is what they always meant, and the database will no longer accept anything else.",
      },
    ],
  },
  {
    version: "2.415.0",
    date: "2026-10-01",
    title: "Housekeeping behind the Files rename",
    highlights: [
      {
        kind: "fix",
        text: "Nothing changes on screen. The documents API now spells its optional scope filter \u201corg\u201d to match what the Files page has said since the last release, still accepting the old spelling so nothing outside breaks. Deploys also stopped printing a dozen lines about an available tool update every time.",
      },
    ],
  },
  {
    version: "2.414.0",
    date: "2026-09-30",
    title: "Groundwork: who is booked on what, week by week",
    highlights: [
      {
        kind: "improvement",
        text: "The last of the foundations. Planning which people are booked to which projects, a week at a time, moves out of one vertical\u2019s add-on and into the platform \u2014 the chargeable counterpart to the non-chargeable hours that moved a few releases ago. Between them they account for a person\u2019s week. Still nothing new to see in your workspace.",
      },
    ],
  },
  {
    version: "2.413.0",
    date: "2026-09-30",
    title: "Housekeeping: the migration tooling knows who is who",
    highlights: [
      {
        kind: "fix",
        text: "Nothing changes on screen. Thirteen columns that record which person did something were invisible to the checks that run when an organisation's data is moved between installations, so a move could have left them pointing at people who had not come across. They are registered now, and a test stops the list going stale again.",
      },
    ],
  },
  {
    version: "2.412.0",
    date: "2026-09-30",
    title: "Files says \u201corg\u201d, like the rest of the product",
    highlights: [
      {
        kind: "improvement",
        text: "In Files, the filter for documents that belong to no particular project now reads \u201cOrg-wide\u201d rather than \u201cFirm-wide\u201d, and the button beside it reads \u201cAdd to org files\u201d. Same documents, same permissions \u2014 but \u201cfirm\u201d is a word for one kind of business, and everywhere else the product calls this your organisation.",
      },
    ],
  },
  {
    version: "2.411.0",
    date: "2026-09-30",
    title: "Security: framework patch",
    highlights: [
      {
        kind: "fix",
        text: "Updated the web framework to take a security patch for a critical vulnerability published today. The affected feature is one this product does not use, so nothing here was exposed \u2014 but running an unpatched framework is not a position worth holding.",
      },
    ],
  },
  {
    version: "2.410.0",
    date: "2026-09-30",
    title: "Tidying up behind the groundwork",
    highlights: [
      {
        kind: "fix",
        text: "Nothing changes on screen. A weekly report's entry now refers to its project phase properly rather than by a loose id, which the last release made possible \u2014 so retiring a phase can no longer leave a reported week pointing at nothing. Two source files also stopped being treated as binary, which is invisible to you and makes them reviewable again for us.",
      },
    ],
  },
  {
    version: "2.409.0",
    date: "2026-09-30",
    title: "Groundwork: projects can run in configurable phases",
    highlights: [
      {
        kind: "improvement",
        text: "The last of the foundations, and still nothing to see in your workspace yet. Projects can be divided into phases an organization defines for itself \u2014 with a fee, a plan for how the hours fall week by week, and a record of which phase an hour or a milestone belongs to. Until now this lived in one vertical's add-on; it is part of the platform from this release.",
      },
    ],
  },
  {
    version: "2.408.0",
    date: "2026-09-30",
    title: "Groundwork: how people are staffed and charged out",
    highlights: [
      {
        kind: "improvement",
        text: "Foundations again, with nothing yet visible in your workspace. The record of how each person is staffed and charged out \u2014 the level they bill at, the hours they are expected to be available for, and whether they are still learning the work \u2014 moves from one vertical's add-on into the platform, so any firm that bills time can use it.",
      },
    ],
  },
  {
    version: "2.407.0",
    date: "2026-09-30",
    title: "Groundwork: the weekly report becomes part of the platform",
    highlights: [
      {
        kind: "improvement",
        text: "Another piece of foundations, with nothing yet to see in your workspace. The weekly report \u2014 one per person per week, with an entry for each project they worked on, covering outcomes, barriers, wins and what next week is meant to look like \u2014 has until now belonged to one vertical's add-on. It is becoming part of the platform, so any firm that asks its people to account for a week can use it.",
      },
    ],
  },
  {
    version: "2.406.1",
    date: "2026-09-30",
    title: "Housekeeping: retired type definitions removed",
    highlights: [
      {
        kind: "improvement",
        text: "Nothing changes on screen. We removed a set of shared data definitions that no part of the app used any more — several had quietly drifted away from the real thing, which is how small inconsistencies creep into new screens. A new automatic check keeps unused ones from building up again.",
      },
    ],
  },
  {
    version: "2.406.0",
    date: "2026-09-30",
    title: "Groundwork: six more practice-management records join the platform",
    highlights: [
      {
        kind: "improvement",
        text: "Still nothing to see in your workspace \u2014 this is the second of several releases moving capability out of one vertical's add-on and into the platform, so that any firm can use it. This one covers how hard a project is being pushed week by week, non-chargeable hours, a milestone's history of moving, imported names matched to people, and a project's numbers captured at close-out.",
      },
    ],
  },
  {
    version: "2.405.0",
    date: "2026-09-30",
    title: "Groundwork: charge-out levels become part of the platform",
    highlights: [
      {
        kind: "improvement",
        text: "Nothing changes in your workspace yet. A firm's charge-out ladder \u2014 the levels people are billed at and the utilisation each is measured against \u2014 has until now belonged to one vertical's add-on; it is becoming part of the platform itself, so any firm that bills time can use it. This release only puts the foundations in place.",
      },
    ],
  },
  {
    version: "2.404.0",
    date: "2026-09-30",
    title: "The assistant answers to the same name it is introduced by",
    highlights: [
      {
        kind: "fix",
        text: "The panel around the assistant was corrected to use your deployment's name for it, but the instructions the model itself reads were not \u2014 so it would still answer \u201cI am\u201d the default product's assistant when you asked it who it was, and told you to wake it with the default wake phrase. The screen and the assistant's own words disagreed, which is worse than either being wrong on its own. Both now come from the same setting.",
      },
    ],
  },
  {
    version: "2.403.0",
    date: "2026-09-30",
    title: "The assistant introduces itself by your deployment's name",
    highlights: [
      {
        kind: "fix",
        text: "On a deployment branded as anything other than the default, the AI assistant still introduced itself under the default product's name \u2014 in its opening heading, its description, the panel header, the label a screen reader reads for its avatar, the dictation hint in Preferences, and the MCP servers copy. The name is a setting on the brand, and an organisation can override it; every one of those places now uses it.",
      },
    ],
  },
  {
    version: "2.402.0",
    date: "2026-09-30",
    title: "A project with no boards stops printing its name twice",
    highlights: [
      {
        kind: "fix",
        text: "Opening a project that has no boards yet showed its name twice \u2014 once in the header bar and again as a large heading directly beneath, on the emptiest screen in the app, which made it look like something had gone wrong rather than like a project waiting for its first board. The bar keeps the name; the page below now says what it is.",
      },
    ],
  },
  {
    version: "2.400.0",
    date: "2026-09-29",
    title: "The overview stops congratulating you on growth it never measured",
    highlights: [
      {
        kind: "fix",
        text: "The Active projects tile carried a green, upward-pointing chip reading \u201c+20\u201d beside the number 20. It was not a comparison with anything \u2014 it was the count printed a second time with a plus in front, so a practice with five hundred active projects would have been told it had gained five hundred, for ever. A trend needs a previous period to compare against, and that tile has none, so the chip is gone rather than invented.",
      },
    ],
  },
  {
    version: "2.399.0",
    date: "2026-09-29",
    title: "The parts of the interface that were painted in a colour that did not exist",
    highlights: [
      {
        kind: "fix",
        text: "The SELECTED filter on Files, Inbox and Bills was the one you could not see: it was drawn in a colour the theme never defined, which leaves no background and white text on a pale page. The unselected filters beside it looked normal, so the row read as though nothing was selected at all.",
      },
      {
        kind: "fix",
        text: "Unread items in the Inbox are marked again. The dot that distinguishes them was painted in the same missing colour, so read and unread looked identical.",
      },
      {
        kind: "fix",
        text: "Error screens have their card and their icon back. Both were drawn in colours that were never defined, so the one screen whose entire job is to be legible when something has gone wrong was bare text on the page.",
      },
      {
        kind: "improvement",
        text: "Hover highlights, quiet background blocks and the guided tour's callouts had the same problem in smaller ways \u2014 twenty-four screens in all now use colours the theme actually defines, and a new check refuses to let a colour that does not exist reach a release again.",
      },
    ],
  },
  {
    version: "2.398.0",
    date: "2026-09-29",
    title: "The sign-in page knows which product it belongs to, cold",
    highlights: [
      {
        kind: "fix",
        text: "On a deployment branded as anything other than the default, the sign-in page showed the DEFAULT product \u2014 its name, its title in the browser tab, its tagline and its logo \u2014 for the first people to reach it after a restart, and then corrected itself as soon as anyone with a session opened a page inside the app. Nothing looked broken at either moment, which is why it lasted: whoever went looking had almost always loaded the app first, and by then it was right. Sign-in now reads the brand in an order that does not depend on what anyone else has opened.",
      },
    ],
  },
  {
    version: "2.397.0",
    date: "2026-09-29",
    title: "Text fields and the chat list stop showing the page through themselves",
    highlights: [
      {
        kind: "fix",
        text: "On a workspace using a skin that draws a texture behind the page \u2014 the drafting grid, for instance \u2014 that texture showed straight through the inside of every text box, dropdown and date field in the app, so the grid lines crossed whatever you had typed. Form controls now sit on their own ground.",
      },
      {
        kind: "fix",
        text: "The channel list in Chat had no surface and no visible edge, so its contents floated on the page and the only outlined thing in the panel was the search box. It now looks like the panel it is, in every state including while it loads.",
      },
    ],
  },
  {
    version: "2.396.0",
    date: "2026-09-29",
    title: "The logo on the sign-in page belongs to your deployment again",
    highlights: [
      {
        kind: "fix",
        text: "On a deployment branded as anything other than the default, the mark beside the sign-in heading described itself as the default product \u2014 visible to anyone reading the page with a screen reader, and in the sidebar too. The heading, the tagline and the browser tab were all correct, so it was the one element disagreeing with everything around it. It now takes the brand from the same place the rest of the page does.",
      },
    ],
  },
  {
    version: "2.395.0",
    date: "2026-09-29",
    title: "Finance stops reporting nothing as zero",
    highlights: [
      {
        kind: "fix",
        text: "Revenue, expenses and net income all read $0.00 for anyone who had not started using the accounting side \u2014 on the same page whose project table counted their work at over a million dollars. Zero is a claim about what the practice took, and an untouched ledger cannot support it. Those three now withhold until something has actually been posted. A firm that does keep its books and had a quiet month still sees $0.00, because that one is a real answer.",
      },
    ],
  },
  {
    version: "2.394.0",
    date: "2026-09-29",
    title: "One answer to \u201chow much time have we recorded\u201d",
    highlights: [
      {
        kind: "fix",
        text: "Finance reported \u201cBillable Hours 0.0h\u201d directly above its own table valuing that same work at over a million dollars. It counted only time a reviewer had approved, while the table counted time people had handed in \u2014 and on a practice that had not started approving yet, one of those is nothing. Handing a week in is now what counts, everywhere, so the two halves of a page can no longer disagree. Screens that genuinely need signed-off time only, like a pay run or contract burn, still ask for it deliberately.",
      },
      {
        kind: "fix",
        text: "Per-head figures read \u201cacross 0 active employees\u201d for firms that had not filled in the HR records, even with everyone on the team able to log in. It now falls back to the people in the organisation, leaving out guests, so the figure works before anybody sets up payroll.",
      },
    ],
  },
  {
    version: "2.393.0",
    date: "2026-09-29",
    title: "Analytics counts finished work even when you do not use boards",
    highlights: [
      {
        kind: "fix",
        text: "The portfolio view reported every project 0% complete for anyone tracking work without boards \u2014 it worked out what \u201cdone\u201d meant from a board\u2019s own columns, and with no board to ask, it answered zero rather than saying it could not tell. One practice read 0% across the board with four out of five of its items finished. It now falls back to each item\u2019s own completion, which is what the same view already used to decide whether something was overdue. Teams who have set up their own done columns still get theirs.",
      },
    ],
  },
  {
    version: "2.392.0",
    date: "2026-09-29",
    title: "A walkthrough no longer disappears behind whatever opens on top of it",
    highlights: [
      {
        kind: "fix",
        text: "The walkthrough card sat below every dialog, panel, dropdown and tooltip in the app. Since the card is the only way to step forward or close the walkthrough, anything that opened on top of it left you stranded with no visible control \u2014 including the What\u2019s New dialog, which appears on the first load after a release, exactly when a walkthrough is most likely to be running. It now sits above all of them, and still below the keyboard skip link.",
      },
    ],
  },
  {
    version: "2.391.0",
    date: "2026-09-29",
    title: "A plugin that had no migrations now has them",
    highlights: [
      {
        kind: "fix",
        text: "One bundled plugin declared eleven tables and shipped no migrations for any of them, so a newly built instance simply never created them: the deploy applied what it had and reported success, and the failure surfaced later as enabling the plugin erroring out half-way, with the plugin recorded as on and its tables absent. Existing instances were unaffected and stayed that way \u2014 the migration is written so it does nothing where the tables already exist. A check now refuses any plugin whose declared tables are not created by its own migrations.",
      },
    ],
  },
  {
    version: "2.390.0",
    date: "2026-09-28",
    title: "Walkthrough steps point at what they are describing",
    highlights: [
      {
        kind: "improvement",
        text: "A walkthrough step could say \u201clook at the aging columns\u201d and then leave you to find them: only a handful of screens had anything a step could point at, so most steps narrated from a card in the corner. Thirty-six screens now mark their content as a target, and the step draws a highlight round it. The mark sits on the body rather than the whole page \u2014 a box round everything, heading and all, is one you learn to ignore.",
      },
    ],
  },
  {
    version: "2.389.0",
    date: "2026-09-28",
    title: "Long walkthroughs keep their Next button",
    highlights: [
      {
        kind: "fix",
        text: "The walkthrough card drew one dash per step along its bottom edge. At five or six steps that read as progress; at sixty it was about 1,200px of dashes inside a 370px card, and it pushed the Next button clean off the edge \u2014 so a long walkthrough opened correctly, showed step one, and offered no visible way to reach step two. The dashes are now a single bar that stays the same size whatever the length, and the exact position is where it already was, in the \u201cN of M\u201d above it.",
      },
    ],
  },
  {
    version: "2.388.0",
    date: "2026-09-28",
    title: "The activity feed shows logged time, and the inbox got a page",
    highlights: [
      {
        kind: "feature",
        text: "Activity only ever showed work items changing, which on a practice that tracks time and not tickets meant it showed nothing at all. It now carries hours logged alongside item changes, newest first, with each half gated on its own terms \u2014 somebody who may read time but not issues sees the time half rather than a refusal, and never the other way round.",
      },
      {
        kind: "feature",
        text: "Notifications had a bell that showed ten and nowhere to see the rest. There is now an Inbox: everything waiting on you, with a count of each kind before the list \u2014 because five hundred notices of which four hundred are the same thing is a different morning from five hundred spread evenly, and a list of any length cannot tell you which you are looking at. You can clear one kind without clearing the others, and the bell no longer fetches the whole inbox to show ten of it.",
      },
    ],
  },
  {
    version: "2.387.0",
    date: "2026-09-28",
    title: "Bills: what the practice owes",
    highlights: [
      {
        kind: "feature",
        text: "Money coming in had a screen; money going out did not. Consultant and supplier invoices were tracked in email and a spreadsheet, so the cost side of a job existed only once somebody totted it up by hand. Accounting now has Bills. Each one records the vendor, the job it belongs to and the client invoice it is recovered through, and the page leads with four figures \u2014 total, paid, owed and past due \u2014 that always add up, because owed and past due are the two halves of the same outstanding money rather than two separate sums. A bill on \u201cpay when paid\u201d terms carries no due date at all and is never shown as overdue: it is not owed until the client settles the invoice it belongs to, and red on a payables screen means go and pay something.",
      },
    ],
  },
  {
    version: "2.386.1",
    date: "2026-09-27",
    title: "The Time off screen opens",
    highlights: [
      {
        kind: "fix",
        text: "Time off shipped yesterday and did not open: it asked the server who everybody was so it could put names beside the requests waiting on you, then read that answer as a list when the list was one level inside it. The screen went down on first load over the least important thing on it. It now reads the answer correctly, treats a name it cannot resolve as simply unknown, and no longer depends on that request succeeding at all \u2014 your own requests and the queue render either way.",
      },
    ],
  },
  {
    version: "2.386.0",
    date: "2026-09-27",
    title: "Ask for time off, and answer the people who asked you",
    highlights: [
      {
        kind: "feature",
        text: "Being away was the one thing the product had no way to say. Holiday, sickness and office closures were arranged in email or a chat message and then, at best, typed in as hours after the fact \u2014 so a week that was already half booked looked completely free to whoever was planning it. Time tracking now has a Time off screen. You pick a reason, a first and last day and how many hours a day you will be away, and it goes to whoever signs off your time; they answer it on the same screen, with a queue that only appears when something is actually waiting on them. Weekends are never counted, so a Friday-to-Monday break is two days and not four, and the hours a request consumes in any given week are worked out from its dates rather than stored \u2014 move a date and the totals simply follow. A request that nobody has answered yet still counts against the week, because a plan that showed only approved leave would show a team as free right up until it was too late to do anything about it.",
      },
    ],
  },
  {
    version: "2.385.0",
    date: "2026-09-27",
    title: "A file can belong to the practice, not just a project",
    highlights: [
      {
        kind: "feature",
        text: "Every document had to be filed against a project, which left nowhere at all for the things that outlive any one job \u2014 the contract template, the certificate of insurance, the standard details, the office handbook. People kept them in email or on a shared drive, outside the tool that was supposed to hold them. There is now a Files section in the sidebar: one list of everything the practice keeps, with the firm\u2019s own documents alongside the ones filed on jobs, filterable by project and searchable by name. Anyone who can read the organisation can browse it; adding something to the firm\u2019s own shelf is an administrator\u2019s act. Documents that belong to a job are shown only to the people who can already open that job, so the library is a way through to what you could always see and never a way around it.",
      },
    ],
  },
  {
    version: "2.384.0",
    date: "2026-09-27",
    title: "You can see your own past timesheets",
    highlights: [
      {
        kind: "feature",
        text: "Until now the only week you could look at was the one you were standing in. Your submitted weeks existed and your supervisor could see the ones waiting on them, but there was nowhere to look back over your own year \u2014 so the ordinary question, \u201cdid I ever submit that fortnight in March?\u201d, had no screen to answer it. Time tracking now has a Past timesheets view: every period of the year, the hours in it, whether it was submitted and when it was last touched, with a year to step back through. Periods you never opened a timesheet for are listed too, showing no hours, because a list of only the weeks you did submit cannot show you the one you forgot.",
      },
    ],
  },
  {
    version: "2.383.0",
    date: "2026-09-27",
    title: "An expense can belong to a project",
    highlights: [
      {
        kind: "feature",
        text: "Expenses could be categorised, approved and posted, but there was no way to say which job one was for. The only link a row carried went through a contract line, which is how government work is billed \u2014 if you bill a project directly, as most practices do, your expenses reached no project at all. That is why a project's profit figure has been treating its expenses as nothing: the column to hold them did not exist. Now an expense can name its project, and the list can be filtered to one. It still defaults to no project, because a great many costs are the firm's rather than a job's \u2014 a subscription, the office broadband \u2014 and quietly charging those to whichever project happened to be first would be worse than leaving them where they belong.",
      },
    ],
  },
  {
    version: "2.382.4",
    date: "2026-09-27",
    title: "Removing a file no longer fails the checks that follow it",
    highlights: [
      {
        kind: "fix",
        text: "When Foreman finished a change that deleted a file, the automated checks that run before anything ships failed \u2014 not because of the change, but because the linter was handed the path of the file that had just been removed and stopped with an error rather than a result. The failure was recorded as \"lint failed\", which reads as a problem with the code. It never was. This is what the nightly cleanup work does by definition, so every cleanup ticket had been failing this way and waiting for a person who had nothing to fix. Deleted files are now left out of that list.",
      },
    ],
  },
  {
    version: "2.382.3",
    date: "2026-09-27",
    title: "A test-only ticket is no longer mistaken for a database change",
    highlights: [
      {
        kind: "fix",
        text: "Yesterday's change stopped Foreman answering questions about how your data is structured, so those wait for a person. It was too broad: it also held back a ticket whose only job was to add tests proving existing behaviour still works, because one of the options described that work as a \u201cmigration step\u201d \u2014 meaning a step in a rollout, not a change to the database. Foreman now only holds back when the wording actually refers to the database. A rollout step, a JSON schema, or migrating users off an old page no longer count.",
      },
    ],
  },
  {
    version: "2.382.2",
    date: "2026-09-26",
    title: "A change that passes every check can now actually ship",
    highlights: [
      {
        kind: "fix",
        text: "Foreman completed a change that passed every check it has \u2014 types, linting, unit tests, a proof that the new test fails before the fix and passes after it, and a full browser-test comparison against the current release \u2014 and was cleared to merge on its own for the first time. It then could not, because the version-bump step leaves two files in a state the merge step refuses to work from. The change was kept and handed over for a person to merge instead, so nothing was lost, but the point of clearing every check is that no person has to. Those two files are now put back before the merge is attempted.",
      },
    ],
  },
  {
    version: "2.382.1",
    date: "2026-09-26",
    title: "Foreman no longer decides how your data is shaped",
    highlights: [
      {
        kind: "fix",
        text: "When Foreman is set to answer its own questions rather than wait, it was also answering questions about how your data should be structured. One ticket asked how a Program Increment should relate to the sprint board; Foreman decided to add a new kind of record that owns sprints, and to require every sprint to belong to one \u2014 then spent forty minutes building it. Nothing reached production, because a change that alters the database always waits for a person. But the answer to that question governs every later choice about sprints and planning, and the moment to disagree with it is before the work, not after. Foreman now holds back on any question whose answer would change how records relate to each other, and says on the ticket that it has done so. Questions about how a screen or a feature behaves are unaffected.",
      },
      {
        kind: "fix",
        text: "Leftover folders that briefly hold a copy of the Claude credentials are cleaned up at startup, and the count of what was removed \u2014 and of anything that could not be \u2014 is now recorded. Previously a folder it could not delete was skipped without a trace, which is how a set of them accumulated unnoticed since August.",
      },
    ],
  },
  {
    version: "2.382.0",
    date: "2026-09-26",
    title: "Record types added by a plugin can now actually be picked",
    highlights: [
      {
        kind: "fix",
        text: "On the Import screen, choosing a record type contributed by one of your plugins did nothing — the card was there and clickable, but the screen simply returned to the list of choices. Those imports are now reachable, which is what makes them usable at all.",
      },
    ],
  },
  {
    version: "2.381.0",
    date: "2026-09-26",
    title: "An Import screen for the whole organisation",
    highlights: [
      {
        kind: "feature",
        text: "Settings now has an Import screen for bringing in an export that spans every project at once, rather than importing one project at a time. Upload the file, check the columns it matched, see exactly what would be created or changed, and only then commit it.",
      },
    ],
  },
  {
    version: "2.380.0",
    date: "2026-09-26",
    title: "Import a whole organisation's worth of records in one go",
    highlights: [
      {
        kind: "feature",
        text: "An export from another system can now be imported across the whole organisation rather than one project at a time, creating any projects it names that do not exist yet. Checking the file reports exactly what it would create and change, and writes nothing until you say so.",
      },
    ],
  },
  {
    version: "2.379.1",
    date: "2026-09-26",
    title: "A Claude connection that had quietly expired can now repair itself",
    highlights: [
      {
        kind: "fix",
        text: "A connected Claude account could end up storing an expiry date of 1 January 1970, and when that happened the connection was stuck for good. The page went on saying it was connected \u2014 while showing, if you looked closely, that the authorization was valid until December 1969 \u2014 and every request made with it failed. Worse, the automatic renewal that exists precisely for an expired token read that date as \"this token never expires\" and skipped renewing it, so nothing short of disconnecting and reconnecting by hand would fix it. An expiry in the past is now always treated as needing renewal, whatever the date, and a connection with no expiry recorded at all is still left alone as before.",
      },
      {
        kind: "fix",
        text: "Foreman could describe a dead connection as a momentary blip. When a build could not use the Claude connection, the explanation it gave checked only that a token was stored and could be decrypted \u2014 not that the token was usable \u2014 so a credential that was expired, or that decrypted to nothing at all, was reported as \"no action needed, the connection is live\". One such credential produced that message on every attempt for half an hour while nothing could be built. The explanation now distinguishes an expired credential and an empty one from a genuine momentary failure, and says to reconnect when that is what is actually needed.",
      },
      {
        kind: "fix",
        text: "Two of Foreman's checks on its own work could not run at all on any change that included a version bump, which in practice means every change. One refused because the release files looked modified; the other refused because the same files were tidied up while it was watching. Bug fixes were therefore unable to produce the evidence that they fix the bug, and changes to a screen were unable to produce the evidence that the screen works. Both checks now ignore the release files, which are never the change under test.",
      },
      {
        kind: "fix",
        text: "Foreman's check on whether a screen works could record a broken screen as a working one. The verdict is read from a single line, and the wording it looked for matched any line merely starting with it \u2014 so when the check wrote a heading that named both possible verdicts before giving its real answer, the heading was read as the answer and the real one ignored. A screen described as broken was recorded as verified. The verdict now has to be the whole answer, and an unreadable verdict stops the change for a person to look at rather than passing it.",
      },
      {
        kind: "fix",
        text: "Foreman's record of what happened during a build was silently losing entries whenever a tool it ran produced output containing a byte the database cannot store. The entry was dropped, an error was noted where nobody would see it, and the build carried on \u2014 so the history simply had gaps in it with nothing to say why. That byte is now removed before the entry is stored.",
      },
      {
        kind: "fix",
        text: "Temporary folders holding a live copy of the Claude credentials could be left behind when a build crashed, and nothing ever cleaned them up. Twenty-one had accumulated, the oldest from late August, six of them still containing a usable token. They are now removed at startup along with the folders that were already being cleaned.",
      },
    ],
  },
  {
    version: "2.379.0",
    date: "2026-09-26",
    title: "Import data from another system, across the whole organisation",
    highlights: [
      {
        kind: "feature",
        text: "A project can now record the id it carries in whatever system it was imported from. That id is what a repeated import matches on, so re-importing next week's export updates the same projects instead of creating a second copy of each one.",
      },
      {
        kind: "improvement",
        text: "Plugins can add their own importable record types to the import wizard, so an export from a tool a particular practice uses can be brought in through the same upload-and-map screen as everything else. Only plugins the organisation has switched on can offer them.",
      },
    ],
  },
  {
    version: "2.378.5",
    date: "2026-09-25",
    title: "Answering one of Foreman's questions no longer looks like answering all of them",
    highlights: [
      {
        kind: "fix",
        text: "When Foreman is waiting on more than one decision and you chose an answer to one of them, every other open question briefly showed the same feedback — so it looked as though you had answered them all at once. Only the one you clicked was ever sent; the fault was entirely in what the screen showed back to you, which is the worse kind, because there is no way to tell from looking what you actually did. The feedback now applies to the question you answered, and the remaining choices on that question stay locked until it is sent so a second click cannot contradict the first.",
      },
      {
        kind: "fix",
        text: "The nightly cleanup setting described itself as putting new tickets somewhere you would see them before anything was built from them. That was not true — whether they get built depends on whether the cleanup project is one Foreman delivers for, and once it is, they are picked up like any other ticket. The description now says what actually decides it.",
      },
    ],
  },
  {
    version: "2.378.4",
    date: "2026-09-25",
    title: "Sign-in and admin endpoints are now always reviewed by a person",
    highlights: [
      {
        kind: "fix",
        text: "Foreman treats some parts of the codebase as always requiring a person's approval before a change to them can ship, however small it is — the sign-in and permission code among them. That protection covered the underlying code but not the endpoints the browser actually calls, so a change to signing in, multi-factor setup, password reset, the list of permitted email addresses, or the control that installs updates was judged only on how large it was. Those endpoints are now covered. This was found while watching the nightly cleanup run propose a change to exactly those files; the change was stopped by an unrelated check, which is luck rather than the protection working.",
      },
      {
        kind: "fix",
        text: "When Foreman asks you to choose between options, the longer ones were being cut off mid-sentence before they were ever saved — so the full wording existed nowhere, including on the ticket itself. Three of ten live questions were affected, one of them ending mid-clause while describing what you would be committing to. The full text is now kept, and shortened only where a surface genuinely cannot show it, on a word boundary rather than mid-word. Long answers in the console also now wrap instead of running off the side of the screen.",
      },
    ],
  },
  {
    version: "2.378.3",
    date: "2026-09-25",
    title: "Foreman can finish more of its own work without stopping to ask",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman sets a change aside for a person when it judges the change too large to land on its own, and the limits it used for that — eight files, four hundred lines — were carried over from an early guess and never checked. They were stopping work it had already finished and checked: one change arrived with its build clean, its browser check clean and its own reviewer recommending approval, and was set aside anyway for being ten files. The limits are now thirty files and fifteen hundred lines, which covers everything Foreman has actually produced to date with room to spare. Changes that touch the database schema or security-sensitive code are unaffected — those are set aside on what they touch rather than how big they are, and still always will be.",
      },
      {
        kind: "improvement",
        text: "A side effect worth naming, because it is the larger one: a change set aside as too large also skipped the reproduction and browser-regression checks that run on everything else, so the evidence needed to clear it was never gathered — the size limit was quietly starving the thing that would have let the work through. With fewer changes set aside, that evidence now gets collected in the normal course.",
      },
    ],
  },
  {
    version: "2.378.2",
    date: "2026-09-24",
    title: "Foreman can tell again whether its work was changed after the fact",
    highlights: [
      {
        kind: "improvement",
        text: "The previous release stopped Foreman's record of \"was this change corrected by a person afterwards\" from reporting a figure it could not know. This one restores the figure. It used to work by asking who wrote each commit, which failed entirely once the machine doing the work had no name GitHub recognised — and even at its best could never spot a correction made by the same person who opened the request, which here is most of them. It now compares what was finally merged against exactly what Foreman built, which needs no names at all. Where a branch was rebuilt onto newer work and the comparison cannot be made, it records that it does not know rather than guessing either way.",
      },
    ],
  },
  {
    version: "2.378.1",
    date: "2026-09-24",
    title: "A measurement that had been reporting a number it could not know",
    highlights: [
      {
        kind: "fix",
        text: "Foreman keeps a record of whether the changes it merges were left alone or corrected by a person afterwards — the figure that is supposed to tell you how far it can be trusted to work unattended. Since late July that record has been wrong for every change: it works by asking who wrote each commit, and the machine doing the work had no name configured, so every commit looked like a person had written it. Eighty-eight merged changes, and the last sixty-eight all counted as corrected whether they were or not. The record now says \"unknown\" in that situation rather than guessing, which also unblocks the separate mechanism that was waiting on this figure to decide whether Foreman may take on larger pieces of work — it had been stuck at zero and could never have moved. Restoring the measurement itself still needs the machine to be given a name of its own.",
      },
      {
        kind: "improvement",
        text: "The nightly cleanup sweep no longer stops to ask a person about every judgement call it meets. It used to raise a ticket and then wait indefinitely, which turned a maintenance job into a queue nobody was working; it now follows whatever decision setting the instance is on. If you have it set to ask before acting, nothing changes — that setting still wins, and nothing the sweep writes can override it.",
      },
    ],
  },
  {
    version: "2.378.0",
    date: "2026-09-22",
    title: "A walkthrough step that changes page now scrolls to what it is pointing at",
    highlights: [
      {
        kind: "fix",
        text: "A step that moves you to another page looked for the thing it was describing before that page had finished rendering, found nothing, and left you at the top of a screen with the highlight somewhere out of sight. It now waits for the page and then scrolls, which was every step in a walkthrough that changes page.",
      },
    ],
  },
  {
    version: "2.377.4",
    date: "2026-09-22",
    title: "Routine dependency updates",
    highlights: [
      {
        kind: "improvement",
        text: "The third-party libraries the product is built on have been moved forward — twenty-seven packages in all, covering the editor, the AI client, file handling, animation and the Google integration. No behaviour is meant to change; these are the routine patches that keep known vulnerabilities from accumulating, and they are shipped together so a single release carries them rather than one release each. Every automated check the product has — type checking, unit tests and the full end-to-end suite — passed against this set before it shipped.",
      },
    ],
  },
  {
    version: "2.377.3",
    date: "2026-09-22",
    title: "When an automated merge stops, it now says why",
    highlights: [
      {
        kind: "fix",
        text: "When Foreman prepares an approved change for merging, it first brings the branch up to date with everything that landed while the work was in progress. If that step stopped for a reason other than a conflict it could resolve, the ticket came back with a message that named no cause — it said only that nothing conflicted, which was true and useless. It now reports exactly what the underlying tool said, so a stalled merge can be read and acted on instead of re-run to find out.",
      },
      {
        kind: "improvement",
        text: "Foreman is running an experiment to decide whether it can safely merge larger changes without asking first, and that experiment only counts a build once the outcome is known. Builds it cannot count were previously lumped into a single number, which made a growing pile look like a growing problem. They are now broken down by reason — and measured against the 173 builds recorded here, 154 of them had never been assessed at all rather than assessed and turned down, which is what the single number had been reporting. Only one of the reasons represents information actually lost, and on this instance it is zero.",
      },
    ],
  },
  {
    version: "2.377.2",
    date: "2026-09-22",
    title: "Tenant data now really is deleted with the tenant",
    highlights: [
      {
        kind: "fix",
        text: "Seven tables behind Foreman — its event feed, its build records and its internal loop bookkeeping — held rows tagged with an organisation but with nothing in the database enforcing that link. Deleting an organisation left those rows behind rather than removing them: 17,034 of them on this instance. Nothing was exposed by it, because every screen in the product filters by the organisation you are signed in to, but data that should have gone was still there. It is now removed with its organisation, and the check that is supposed to catch this class of mistake was itself not running over these tables — it is now, so the same gap cannot open again quietly.",
      },
      {
        kind: "improvement",
        text: "The nightly cleanup sweep added in the previous release now reads a bounded part of the codebase each night — about two dozen areas, rotating so that a different part is covered each night and the whole tree comes round within a fortnight — rather than attempting all of it in one go. On its first run it tried to read everything at once, which would have taken hours and, while it ran, stopped Foreman from picking up work or installing new releases. It now also stops after twenty minutes regardless, and says in its own log how much it got through, so a short night cannot be mistaken for a clean codebase.",
      },
    ],
  },
  {
    version: "2.377.1",
    date: "2026-09-22",
    title: "Foreman can look for work instead of only waiting for it",
    highlights: [
      {
        kind: "feature",
        text: "Foreman has only ever worked on tickets people raised. It can now run a cleanup sweep once a night: it reads the codebase without changing anything, groups what it finds into related batches, and opens one cleanup ticket per batch — each listing exactly which files it proposes to touch and why. The sweep is off until you turn it on, and even then it does nothing until a project with the key CLEANUP exists to receive the tickets, so a mis-set schedule cannot drop machine-written tickets onto a board someone is running a sprint on. Turn it on, pick an hour and how many tickets a night to allow, under Foreman's deploy cadence settings.",
      },
      {
        kind: "improvement",
        text: "Cleanup tickets arrive in the backlog rather than queued to build, so you see them before anything acts on them, and they are capped at two a night by default. Foreman will not answer its own questions on a ticket it raised itself, even when it is otherwise set to decide questions on its own — work it proposed, on code it chose, judged by nobody else is a loop with no outside opinion in it. Areas of the code where a mistake is expensive — sign-in, permissions, database migrations, the deployment files and Foreman's own code — are never included in a sweep.",
      },
    ],
  },
  {
    version: "2.377.0",
    date: "2026-09-22",
    title: "Feedback remembers which walkthrough it came from",
    highlights: [
      {
        kind: "improvement",
        text: "Feedback raised inside a guided walkthrough now records the walkthrough and the step it came from as data rather than only in its text, so everything one release prompted can be read as a single set instead of picked out of the queue by eye.",
      },
    ],
  },
  {
    version: "2.376.4",
    date: "2026-09-21",
    title: "Answer Foreman's open questions in one click — or let it answer them",
    highlights: [
      {
        kind: "feature",
        text: "When Foreman needs a decision before it can build something, it lists the plausible answers. Those were shown as text, mixed in with everything else sitting in the review column, so answering meant reading the options on one screen and then typing a reply on another. The Foreman page now has an \u201cOpen questions\u201d section listing only the tickets that need a decision, with each answer as a button — one click sends it and the build resumes. Tickets still appear in the review queue as well, so nothing moved or disappeared; and when nothing needs you, the section says so rather than vanishing.",
      },
      {
        kind: "feature",
        text: "You can also hand those decisions over. A new setting on the Foreman page — Open questions: \u201cask me\u201d or \u201cForeman decides\u201d — lets Foreman take its own recommended answer instead of waiting. It only does this where it actually made a recommendation; where it had no preference, it still waits for you. Either way the work comes back as a pull request for review before anything ships, and the ticket records that the choice was automatic and how to change it. The default is unchanged: Foreman asks.",
      },
    ],
  },
  {
    version: "2.376.3",
    date: "2026-09-21",
    title: "Foreman tidies up properly after it ships, and can take a note",
    highlights: [
      {
        kind: "fix",
        text: "After merging a change, Foreman refreshes its own working copy so it reads the new version. That step had been failing silently since it was written — the failure was caught and discarded, so nothing reported it, and Foreman was left pointing at the branch it had just shipped rather than the main line. It now does what the code always said it did. This is the third place the same one-line mistake lived; the other two were fixed separately, so a check now covers every such step rather than the one that happened to be noticed.",
      },
      {
        kind: "feature",
        text: "You can now leave Foreman a note on a ticket without it starting work — useful for recording context, a decision, or a constraint you want it to have next time it picks the ticket up.",
      },
    ],
  },
  {
    version: "2.376.2",
    date: "2026-09-20",
    title: "Regression cover for dragging cards into To Do",
    highlights: [
      {
        kind: "improvement",
        text: "The report that cards could not be dragged into To Do from other columns has never reproduced, and still does not. Rather than close it on that, the behaviour is now pinned by nine automated drag scenarios across both board types — including the Sprint board, which is the screen the report came from and had no coverage at all. Nothing about how the boards work has changed; if this ever does break, it now fails a named test instead of arriving as another report.",
      },
    ],
  },
  {
    version: "2.376.1",
    date: "2026-09-20",
    title: "Deleting an organization now deletes that organization's data",
    highlights: [
      {
        kind: "fix",
        text: "Deleting an organization removed the organization but left most of its records sitting in the database — work items, boards, comments, notes, time entries, invoices, payroll, contracts and more. None of it was reachable afterwards, because every screen and every API call is scoped to an organization you belong to, so nothing was exposed; but the data was still there, and a delete that says it removed a tenant's information should actually have removed it. Forty-eight kinds of record were affected. They are now tied to the organization properly, so removing one takes its data with it. Audit history is the deliberate exception — it has to outlive the organization to record that the deletion happened.",
      },
      {
        kind: "improvement",
        text: "Records left behind by earlier deletions are cleared as part of this change. On this instance there were none to clear. Built-in templates and themes that belong to no organization are untouched.",
      },
    ],
  },
  {
    version: "2.376.0",
    date: "2026-08-26",
    title: "A dropdown no longer takes its dialog down with it",
    highlights: [
      {
        kind: "fix",
        text: "While a dropdown was open in a dialog — the Type or Project picker in Submit feedback, say — a click that didn't land on an option closed the whole dialog rather than just the dropdown, discarding anything half-written in it. The click now belongs to the dropdown: the list closes and the form stays exactly as you left it, so you can pick a Type and a Project and submit in one pass.",
      },
    ],
  },
  {
    version: "2.375.6",
    date: "2026-09-20",
    title: "A stalled Foreman job no longer spends a second hour repeating itself",
    highlights: [
      {
        kind: "fix",
        text: "When Foreman picks up a job it had to pause, it resumes the session it was already working in. If that resume runs out of time, it was then starting again from scratch — a fresh attempt that re-read the same work and predictably ran out of the same time, having thrown away the session that at least still knew what it had done. A recent change gave each of those attempts a full ninety minutes rather than forty-five, which quietly turned a wasted hour and a half into a wasted three hours on a single ticket. Foreman now stops after the first attempt when the cause was running out of time, and still starts fresh when the cause was a lost session — which is what that second attempt was actually for.",
      },
    ],
  },
  {
    version: "2.375.5",
    date: "2026-09-16",
    title: "Archived tickets leave the Foreman queue as well",
    highlights: [
      {
        kind: "fix",
        text: "Yesterday's change stopped Foreman picking up archived tickets, but the Foreman page kept listing them — so filing something away made it disappear from your boards while still sitting in the queue of things apparently waiting on you. The page now leaves them out too, both in the review queue and in what Foreman says it will work on next.",
      },
    ],
  },
  {
    version: "2.375.4",
    date: "2026-09-16",
    title: "Archiving a ticket now stops Foreman working on it",
    highlights: [
      {
        kind: "fix",
        text: "Archiving a ticket put it out of sight everywhere a person looks, but Foreman never checked — so it went on picking the ticket up, building it, and adding it to the list of things waiting on you. Filing something away is the clearest way to say \"not this\", and it was the one instruction Foreman could not hear. It now honours archiving everywhere it chooses what to work on, including at the moment it claims a ticket, so archiving something mid-flight takes effect immediately.",
      },
      {
        kind: "improvement",
        text: "Before writing anything, a build now looks for the mechanism this codebase already has for the problem in front of it — another screen doing the same interaction, an existing helper or rule — and extends that rather than adding a second way to do the same thing. Two ways to do one thing drift apart, and then a fix lands in only one of them.",
      },
    ],
  },
  {
    version: "2.375.3",
    date: "2026-09-16",
    title: "Resumed work gets a full working session, and says why it stopped",
    highlights: [
      {
        kind: "fix",
        text: "When you asked Foreman to revisit a piece of work, it was quietly given half the working time a fresh attempt gets — and when it ran out, it simply reported that the attempt had not finished, listing three possible reasons without saying which. Revisited work now gets the same allowance as any other, and when something does stop it, Foreman names what happened: it ran out of time, it ran out of steps while still making progress, or it never started at all. Each of those needs a different response, and telling them apart is the point.",
      },
    ],
  },
  {
    version: "2.375.2",
    date: "2026-09-16",
    title: "Two safeguards that had never been watched work",
    highlights: [
      {
        kind: "fix",
        text: "The safeguard that retries a merge when someone else lands a change at the same moment had been in place for several releases without ever actually running — every merge so far happened to succeed first time. It is now exercised directly, so we know it recovers rather than merely that it was written.",
      },
      {
        kind: "improvement",
        text: "Foreman collects evidence about whether its size limit on automatic merges is too strict, against a standard set in advance. Nothing was assembling that evidence into an answer, so the standard could never actually be applied. Foreman now reports where it stands after each nightly tidy-up — and it only reports, never relaxing the limit on its own. Builds it cannot judge are excluded and counted rather than quietly assumed good.",
      },
    ],
  },
  {
    version: "2.375.1",
    date: "2026-09-15",
    title: "Open an overdue ticket without leaving Sprint Health",
    highlights: [
      {
        kind: "fix",
        text: "Clicking a ticket in Sprint Health's Overdue list (or any of its drill-downs) navigated away to the Issues page, so chasing a few late items meant leaving the board and finding your way back each time. The ticket now opens in the same editable panel every other board uses, and any change you make is reflected in the numbers behind it straight away.",
      },
      {
        kind: "fix",
        text: "Status could not be changed from a ticket opened on a Dashboard, Table, Calendar or RAID board that has no workflow of its own: the picker listed nothing and showed the internal status code (\"review\") in place of its name. Those boards now offer your project's statuses. A board that has its own columns still offers exactly those, in its own order.",
      },
      {
        kind: "fix",
        text: "Sprint Health's Completed and In Progress counts sat at zero and its Status Distribution showed everything as \"To Do\", however far along the work actually was. They now read your project's real workflow, so the board describes the sprint it is reporting on.",
      },
    ],
  },
  {
    version: "2.375.0",
    date: "2026-09-16",
    title: "See what a build actually cost",
    highlights: [
      {
        kind: "feature",
        text: "A build now reports its time and token use the way a finished job does: how long it ran, how much of that was spent waiting on the model rather than running tests and tools, how many tokens went in and out, and how much of the input was served from cache. A high cached share means a cheaper build, not a more expensive one.",
      },
      {
        kind: "fix",
        text: "The note explaining the token figure had been wrong since it was last changed. It said cache usage was excluded when it had in fact been included for months, so a perfectly efficient build looked alarming to anyone reading it. It now says what the number is — and what it is not.",
      },
      {
        kind: "fix",
        text: "The token figure itself was also reading a field that covers only the main agent, leaving out work handed to helpers. It now reads the figure that covers everything, so a build that delegates is no longer under-reported.",
      },
    ],
  },
  {
    version: "2.374.4",
    date: "2026-09-16",
    title: "A release's notes were filed under the wrong version number",
    highlights: [
      {
        kind: "fix",
        text: "The note describing the assistant's sprint-data fix — “Asking the assistant for sprint data no longer ends in a database error” — was filed against version 2.369.1 instead of 2.374.2, the release it actually shipped in. So 2.374.2 appeared to ship with no notes at all, while 2.369.1 showed two unrelated changes. The note now sits under the version it belongs to. Nothing about the fix itself has changed; only where it is listed.",
      },
    ],
  },
  {
    version: "2.374.3",
    date: "2026-09-16",
    title: "A reworked change stops describing the problem it fixed",
    highlights: [
      {
        kind: "fix",
        text: "When you asked Foreman to rework a change, it updated the work itself but left the change's own summary describing the original problem — so a fix that had been made and checked still read, to anyone opening it, as though the fault were still there. That summary is also one of the things Foreman weighs when recommending whether to accept a change, so a corrected piece of work could be sent back on the strength of a stale description of it. Reworking now rewrites the summary to match what was actually done.",
      },
    ],
  },
  {
    version: "2.374.1",
    date: "2026-09-16",
    title: "A release note could corrupt the notes file while merging",
    highlights: [
      {
        kind: "fix",
        text: "When two changes each added a release note and one was brought up to date against the other, the two notes could be spliced together into a single broken entry — one note's beginning joined to the other note's ending. Nothing reported it at the time; the damage only surfaced much later as a batch of confusing errors pointing at a part of the file that was fine. A change caught by this could not be released until someone repaired the file by hand. Release notes are now combined the careful way, which was always the intended behaviour.",
      },
    ],
  },
  {
    version: "2.374.0",
    date: "2026-09-16",
    title: "Foreman stops blaming a working connection",
    highlights: [
      {
        kind: "fix",
        text: "When Foreman could not read the Claude connection it works through, it always said the same thing — that there was no connection, and that you should go and connect one. That covered three quite different situations, and the most common of them was a momentary read failure on a connection that was perfectly fine. It happened on 2026-09-15: a ticket was skipped for a missing connection, and another ticket built successfully for the same organisation sixty seconds later. Foreman now distinguishes a connection that was never made, one whose stored credential cannot be decrypted, and one that simply failed to read for a moment — and tells you the follow-up that actually applies, including \"nothing\" when nothing is wrong.",
      },
      {
        kind: "fix",
        text: "A momentary read failure no longer counts against a ticket. Foreman gives up on a ticket after repeated failures so that an organisation which genuinely has not connected stops occupying the queue — but a working organisation was being charged for those blips too, which could quietly drop healthy work.",
      },
    ],
  },
  {
    version: "2.373.0",
    date: "2026-09-16",
    title: "Approving a change survives a busy main branch",
    highlights: [
      {
        kind: "fix",
        text: "Approving a change could fail outright if anything else merged in the same moment. GitHub refuses a merge whose target branch moved between reading the change and applying it — a timing race, not a real conflict — and Foreman treated that refusal as final, parking the work for a human even though nothing was wrong with it. It now re-reads and tries again, briefly, which is all the situation ever needed.",
      },
      {
        kind: "improvement",
        text: "Only that specific race is retried. A genuine conflict, a failing check or a permissions problem still stops on the first attempt, so a change that truly cannot be merged is never made to look like one that can.",
      },
      {
        kind: "improvement",
        text: "When a merge is refused, Foreman now records what it had been told about the change's readiness a moment earlier. Two quite different problems used to produce the same one-line failure, which is why this one took three attempts to pin down.",
      },
    ],
  },
  {
    version: "2.372.5",
    date: "2026-09-16",
    title: "When approving a change fails, Foreman now says why",
    highlights: [
      {
        kind: "fix",
        text: "If the safety re-check that runs while approving a change failed, Foreman reported only that a command had failed — not what it said — and then deleted the workspace holding the evidence, so the reason was gone for good. It now reports what the check actually said, whether the main branch had really moved underneath (checked rather than assumed), and whether the machine ran out of memory instead of finding a real problem.",
      },
      {
        kind: "fix",
        text: "A release note re-applied while updating a change against newer releases could be written into the wrong part of the notes file, silently, after the file was reorganised. It now writes to the right place and fails loudly if the file is ever reshaped again, instead of quietly doing nothing.",
      },
    ],
  },
  {
    version: "2.372.4",
    date: "2026-09-16",
    title: "The Foreman console stops calling a working daemon idle",
    highlights: [
      {
        kind: "fix",
        text: "Every five minutes, Foreman tidies the parked and completed side of its board — and while it did that, which takes about eighty seconds, it stopped telling the console it was alive. The status pill would fade from green to amber “idle” for the better part of a minute, on a daemon doing exactly what it should, and then snap back. Measured over six consecutive cycles on the running instance: the gap between check-ins was about 78 seconds most of the time and about 160 seconds on every third one, landing either side of the two-minute mark the pill uses. Foreman now keeps reporting itself during the tidy-up, so the pill stays green unless something is genuinely wrong. Nothing about what Foreman does, or how often it does it, has changed — only what it says about itself while doing it.",
      },
      {
        kind: "improvement",
        text: "This was the third and last place the same gap could appear: the daemon reports its health at one point in each cycle, so any long piece of work inside that cycle used to leave a stretch of silence behind it. The two earlier cases — a paused daemon, and a preview build — were already fixed. There is now a test covering the general rule rather than the three known spots, so a fourth long-running step added later cannot reintroduce it quietly.",
      },
    ],
  },
  {
    version: "2.372.3",
    date: "2026-09-16",
    title: "Approving a change no longer fails when it needs updating against several releases",
    highlights: [
      {
        kind: "fix",
        text: "When you approve a finished change, Foreman first brings it up to date with everything released since it was written. If that needed routine adjusting more than once — which happens whenever the change itself spans several steps — Foreman stopped after the first and reported a raw error, and the work had to be reassembled by hand. It now carries the update through to the end however many steps it takes, while still stopping for a person when the clash is a real disagreement in the code rather than bookkeeping.",
      },
      {
        kind: "fix",
        text: "Two pieces of Foreman's own work finished close together can now be released without one of them having to be rebuilt by hand, the same way the main application's release notes were fixed earlier.",
      },
    ],
  },
  {
    version: "2.372.1",
    date: "2026-09-16",
    title: "Two changes released close together no longer collide over the release notes",
    highlights: [
      {
        kind: "fix",
        text: "Every release adds an entry to these notes, and each one was added at the very top of the same file — so two pieces of work finished around the same time always clashed over that one spot, and a change that waited while several releases went out clashed with every one of them. Yesterday that left three finished changes unable to merge, one of which had to be reassembled by hand. Entries can now be added anywhere in the file and are put in order automatically when you read them, so work finished in parallel merges without anyone untangling it.",
      },
    ],
  },
  {
    version: "2.372.2",
    date: "2026-09-16",
    title: "Foreman finishes what it starts, and stops calling a paused daemon dead",
    highlights: [
      {
        kind: "fix",
        text: "Foreman's builds were being cut off part-way through. Each one carried a limit on how many steps it was allowed to take, and when a ticket needed more thinking than that number allowed, the work was interrupted — no answer produced, the whole cost already spent, and the ticket handed back for a person to pick up. The limits were guesses, and the measurements say they were guesses in the middle of the range they were meant to cover: the review step was being cut off on roughly a fifth of its runs and the on-screen verification step on about a quarter, even after both had already been raised once. Foreman now works a ticket through to its own conclusion and is bounded by time instead — which was already the real limit — so a job that needs longer takes longer rather than being abandoned near the end. “Hit the turn limit” is gone from the activity feed.",
      },
      {
        kind: "fix",
        text: "The Foreman console could greet you with a red “Stale — daemon not responding” the instant you switched autonomous delivery back on — for a daemon that was running perfectly well and got on with its work seconds later. A paused Foreman was not recording that it was still alive, so its last-seen time sat frozen for however long the pause lasted. That was invisible while it was paused, because the console showed “Paused” and looked no further; un-pausing removed that and left the stale time on display until the next check came round. A paused daemon now records that it is alive every minute, so resuming reads as resumed and “Stale” means the daemon really has stopped.",
      },
      {
        kind: "fix",
        text: "Separately, the console and the daemon were asking different questions about whether delivery was paused at all: the daemon also requires at least one project still in its pool, so archiving or removing the last pooled project would quietly stop it working while the console went on believing it should be busy — and then called it dead when no activity arrived. Both now decide the same way.",
      },
    ],
  },
  {
    version: "2.372.0",
    date: "2026-09-15",
    title: "Notes boxes rest four lines deep, so you can read what you type",
    highlights: [
      {
        kind: "improvement",
        text: "Every “Notes” box in the product — on meetings, contracts, contacts, partners, compliance assessments and the PM trackers — sat about one line deep, so a note longer than a few words scrolled out of sight while you were still writing it, and the only way to read it back was to save the record and reopen it. Each of those fields had been written to be two, three or four lines tall, but browsers were ignoring that instruction entirely and sizing them to whatever had been typed so far. Every multi-line field now actually rests at the depth it was written to have, Notes fields rest four lines deep, and all of them still grow as you keep typing and can be dragged taller. Nothing about what gets saved, or when, has changed.",
      },
      {
        kind: "improvement",
        text: "The report behind this — “the Notes input box is one line deep” — did not say which screen it was on, and every Notes field in the app is the same underlying control, so the depth was fixed once in that control. Boxes meant to stay compact — the retro board's add-a-note composer, the inline comment editors — keep the smaller size they were given rather than being deepened along with them. Four lines deep is the depth we assumed was wanted for Notes; if that is too shallow or too deep, a single screen can be changed on its own.",
      },
    ],
  },
  {
    version: "2.371.5",
    date: "2026-09-15",
    title: "Foreman can now find out whether its own size limit is the right one",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman sets aside any change above a fixed size — nine files or four hundred lines — for a person to approve. Nobody has ever been able to tell whether that limit is set sensibly, because a change it sets aside skips the very checks that would show whether it was actually risky, so the evidence needed to judge the limit could never be gathered. There is now an optional experiment: set a number of samples and Foreman runs those remaining checks on that many more set-aside changes before handing them over, adding roughly ten to fifteen minutes each. It counts down and stops on its own, it is off unless you turn it on, and the change is still handed to you either way. The standard it must meet to justify relaxing the limit was written down before any results came in, so the answer cannot bend to whoever reads it.",
      },
    ],
  },
  {
    version: "2.371.4",
    date: "2026-09-15",
    title: "Client details need CRM access, and the API key reference explains project scoping",
    highlights: [
      {
        kind: "fix",
        text: "The client list — including legal names, email addresses and phone numbers — was available to anyone who could read projects, rather than requiring CRM access the way contracts, partners and products always have. That also meant an API key issued only for work tracking could read it. Viewing or adding clients now needs CRM permission.",
      },
      {
        kind: "improvement",
        text: "The API & MCP reference on the API keys page now covers limiting a key to specific projects, which it never mentioned even though the option exists when you create one. It also describes the item-writing scope accurately — it allows updating items and posting comments, not just creating them, and deliberately does not allow deleting — and explains that a mistyped filter now returns an error instead of quietly returning unfiltered results.",
      },
    ],
  },
  {
    version: "2.371.3",
    date: "2026-09-15",
    title: "Foreman's own release notes can no longer fall silently out of date",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman had shipped seven releases whose changes were never written down, because nothing checked that a release documented itself — the main application has had that check for months, but Foreman's own component did not. It does now: a release that bumps its version without describing what changed fails to build. The seven undocumented releases have been written up from their commit history, so the record is complete again.",
      },
    ],
  },
  {
    version: "2.371.2",
    date: "2026-09-15",
    title: "A delivery no longer fails because GitHub had not finished thinking",
    highlights: [
      {
        kind: "fix",
        text: "When you approve a finished change, Foreman rebases it onto the latest code and then merges it. GitHub works out whether a change can be merged in the background, and for a few seconds after that rebase it has no answer yet — so the merge was being refused with a message blaming the main branch for having moved, when it had not moved for seven minutes. The change was set aside as a failed delivery even though nothing was wrong with it; approving it again a few minutes later merged it with no other change. Foreman now waits for that answer before merging, so an approval no longer fails on a race it cannot see.",
      },
    ],
  },
  {
    version: "2.371.1",
    date: "2026-09-15",
    title: "Foreman no longer stops working because of a question from July",
    highlights: [
      {
        kind: "fix",
        text: "Foreman pauses taking on new work when too many finished items are waiting on a person, so it cannot pile up work faster than anyone can review it. But that count included every item it had ever set aside, going back months, and nothing removed an item from it except someone acting on that item — so the count only ever grew, hit its ceiling once, and stayed there. Delivery stopped entirely, and no amount of Foreman working better could restart it: fourteen of the twenty items holding it shut were more than a fortnight old and six dated from July. The pause now reflects the current rate rather than all history — items stop counting toward it after fourteen days. Set aside a full ceiling's worth of work in a fortnight and Foreman still pauses; what it can no longer do is stay paused over a question nobody answered seven weeks ago. Nothing is hidden or closed: every item still appears in the review queue exactly as before.",
      },
    ],
  },
  {
    version: "2.371.0",
    date: "2026-09-15",
    title: "Ctrl+K files an issue from the timeline, without reaching for the mouse",
    highlights: [
      {
        kind: "feature",
        text: "On a Timeline / Gantt board, ⌘K (Ctrl+K) now offers \"New issue in <project> timeline\" alongside search. Choosing it opens the full create dialog — the same one the board's own \"New issue\" button opens, with every field — already pointed at that project and that board's workflow. If a row is selected, or your pointer is resting on one, its planned start and due dates come across as the new issue's, so filing work alongside what you were reading doesn't mean retyping its schedule. It works in fullscreen too, where the toolbar and its button are hidden and the keyboard is the only way in.",
      },
      {
        kind: "improvement",
        text: "ASSUMED, and worth confirming: Ctrl+K opens the command palette with a New Issue action in it, rather than jumping straight into a create form. The context carried over is the project and board you are on plus the dates of the row in focus — the Gantt has no separate \"program\" grouping to scope to, so the project in scope is what the new issue is filed under. The rest of the app is unchanged: the palette's existing quick \"Create work item\" is still there everywhere, and only the Timeline publishes this richer context for now.",
      },
      {
        kind: "fix",
        text: "The create-issue dialog no longer opens holding the planned start date from the last issue you drafted — every field now starts clean.",
      },
    ],
  },
  {
    version: "2.370.3",
    date: "2026-09-15",
    title: "The biggest changes no longer reach you unreviewed",
    highlights: [
      {
        kind: "improvement",
        text: "When Foreman finishes a change that is too large or too sensitive to merge on its own, it hands the work to a person — and until now it handed it over with no opinion attached, because its code reviewer only ran on changes small enough to merge automatically. So the changes most in need of a second read were the only ones that never got one: over the last fortnight the reviewer ran on three of ten tickets, and every large change on record reached a person cold. Now a change that is set aside for you has already been read by an independent reviewer, and that verdict arrives with it. The review is advisory only — it can never approve a change or let one merge on its own, and a change whose tests are failing is still set aside without spending a review on it.",
      },
    ],
  },
  {
    version: "2.370.2",
    date: "2026-09-15",
    title: "A key limited to one project can no longer see the names of the others",
    highlights: [
      {
        kind: "fix",
        text: "An API key restricted to specific projects correctly refused to open any other project, but the project list still showed every project in the organisation — their names, keys and counts. For a key handed to an outside script or integration, that disclosed the shape of work it was never meant to know about. The list now shows only the projects the key was given.",
      },
    ],
  },
  {
    version: "2.370.0",
    date: "2026-09-15",
    title: "Search — and alphabetical order — when you assign people",
    highlights: [
      {
        kind: "feature",
        text: "Assigning an issue no longer means scrolling an unordered list of everyone in the organisation. The assignee pickers on the New issue dialog and the issue detail panel now list people alphabetically and accept a search: type any part of someone's name or their email address to narrow it. The request did not say what the list should be ordered by or what search should look at, so we sorted by the name already shown in each row (falling back to the email address for people without one) and match your typing against both the name and the email, even though only the name is displayed.",
      },
    ],
  },
  {
    version: "2.369.3",
    date: "2026-09-15",
    title: "Open an overdue ticket without leaving Sprint Health",
    highlights: [
      {
        kind: "fix",
        text: "Clicking a ticket in Sprint Health's Overdue list (or any of its drill-downs) navigated away to the Issues page, so chasing a few late items meant leaving the board and finding your way back each time. The ticket now opens in the same editable panel every other board uses, and any change you make is reflected in the numbers behind it straight away.",
      },
      {
        kind: "fix",
        text: "Status could not be changed from a ticket opened on a Dashboard, Table, Calendar or RAID board that has no workflow of its own: the picker listed nothing and showed the internal status code (\"review\") in place of its name. Those boards now offer your project's statuses. A board that has its own columns still offers exactly those, in its own order.",
      },
      {
        kind: "fix",
        text: "Sprint Health's Completed and In Progress counts sat at zero and its Status Distribution showed everything as \"To Do\", however far along the work actually was. They now read your project's real workflow, so the board describes the sprint it is reporting on.",
      },
    ],
  },
  {
    version: "2.369.2",
    date: "2026-09-15",
    title: "The API tells you when a filter you asked for does not exist",
    highlights: [
      {
        kind: "fix",
        text: "Searching or exporting work items with a filter the API did not recognise quietly ignored it and returned an unfiltered page, so a request that looked like it had filtered came back with plausible but wrong results — one integration paged through the same 25 items sixteen times before realising. Unrecognised filters now return a clear error naming them, instead of an answer that cannot be trusted.",
      },
    ],
  },
  {
    version: "2.369.1",
    date: "2026-09-15",
    title: "API keys are now limited by the scopes they were given",
    highlights: [
      {
        kind: "fix",
        text: "A key created by an organisation owner could do more than the scopes it was issued with allowed — including actions a read-only key should never be able to take. Keys are now held to exactly the access they were granted, no matter who created them. Anyone relying on a narrow key to limit what a script or integration can reach should review what those keys are used for, since some may have had more access than intended.",
      },
    ],
  },
  {
    version: "2.374.2",
    date: "2026-09-15",
    title: "Asking the assistant for sprint data no longer ends in a database error",
    highlights: [
      {
        kind: "fix",
        text: "Ask the assistant to pull your sprint data — to prepare a retro, say — and it sometimes answered with a raw database error instead. When it reached for a sprint or project it had not looked up first, it passed along an id the database could not read, and the whole reply fell over at that point. Two separate steps could trip over the same bad id, so both were fixed: the tool now tells the assistant the id was not a real one and to look the record up by name, and the check that decides how sensitive a project's data is no longer stumbles on an id no project could have. The assistant retries and answers you. If a lookup fails for any other reason, you get a plain explanation rather than the database's own words.",
      },
    ],
  },
  {
    version: "2.369.0",
    date: "2026-09-15",
    title: "Scroll through time on the timeline",
    highlights: [
      {
        kind: "feature",
        text: "The Gantt timeline no longer stops at the first and last dates on your board. Scroll into either edge of the chart and it keeps going — another quarter of calendar appears each time, left or right, as far back or as far forward as you care to look, at whatever zoom you are on. Short plans get room to scroll into as well, so you can look at next year on a board that only covers next week. Where the request left the choice open — truly unbounded scrolling versus simply a wider fixed margin around your work — we built the unbounded version, and only the dates near your view are drawn, so panning years out stays quick.",
      },
    ],
  },
  {
    version: "2.368.12",
    date: "2026-09-15",
    title: "Deliveries stop failing on a step that was already fixed elsewhere",
    highlights: [
      {
        kind: "fix",
        text: "Foreman's final step — merging a finished change and pushing it — ran a command that could never succeed where it runs, because that workspace always holds generated files it is not allowed to discard. The same problem was found and fixed two weeks ago in the tidy-up that follows a delivery, but not in the delivery itself, so every failed delivery on record is this one step refusing to run. Worse, it could report a delivery as failed more than a minute after it had actually succeeded, telling a reviewer their change had not shipped when it already had.",
      },
      {
        kind: "improvement",
        text: "Foreman gives its own reviewer and its screen-checker room to finish. Both were limited to fewer steps than the work usually takes — the review limit sat almost exactly on the length of an average review — so a review that ran long was abandoned with nothing to show for it and the ticket was set aside for a person, even when the change had already been proven correct. Longer limits mean fewer abandoned runs, which costs less rather than more. Its own sense of how long a job has been running now counts the whole job, not just the part after the first pause.",
      },
    ],
  },
  {
    version: "2.368.11",
    date: "2026-09-15",
    title: "Clearing a tag filter gives you your sprint board back",
    highlights: [
      {
        kind: "fix",
        text: "On a sprint board, clearing a tag filter handed back the wrong board. \"Clear\" reset every filter to empty — including the sprint the board was showing — so a board narrowed to one tag opened out to every item in the project, backlog and finished sprints included, and the sprint header was replaced by \"No active sprint\". Clearing now restores the board you were actually looking at: the same sprint, all of its cards, every column back. Unticking the last tag and pressing \"Clear\" now land in exactly the same place. Two things follow from the same change: an untouched sprint board no longer shows a \"Clear\" button (or a filter count) for a sprint scope you never chose, and clearing your filters no longer undoes your swimlane grouping — that is how you chose to look at the board, not something narrowing it.",
      },
      {
        kind: "improvement",
        text: "ASSUMED, and worth confirming: \"clearing the filter\" means emptying the tag selection — by unticking the last tag or pressing \"Clear\" — and it restores every column and card exactly as the board was before you filtered, while leaving the rest of your view alone (grouping, scroll position, and which sprint you are on all stay put). \"Clear\" still clears all the filters at once, not just tags.",
      },
    ],
  },
  {
    version: "2.368.10",
    date: "2026-09-15",
    title: "A delivery in progress is no longer thrown away by an update",
    highlights: [
      {
        kind: "fix",
        text: "When an update arrived while Foreman was part-way through a piece of work, it waited for that work to finish — but only for thirty minutes, which is almost exactly how long an average job takes. So roughly half the time the update gave up and restarted anyway, discarding work that was nearly done and starting it again from scratch; one job lost around forty minutes this way. It now waits three hours, the same point at which it already tells you a job looks stalled, so a job in progress is finished rather than repeated.",
      },
      {
        kind: "improvement",
        text: "Foreman's record of how much it spends on each job was counting only a small fraction of it, because the bulk of what a long job re-reads each step was never added up. Those figures were therefore far too low to be useful for judging cost. They are now counted the same way everywhere, and a step that reports nothing is recorded as unknown rather than as zero.",
      },
    ],
  },
  {
    version: "2.368.9",
    date: "2026-09-15",
    title: "A ticket's title and description save themselves now",
    highlights: [
      {
        kind: "fix",
        text: "Editing a work item's title or description and then closing the panel used to discard the change without a word — the panel kept showing the new text while the old one stayed in the database. Both fields now save the moment you click away (or press Enter on a title, \u2318/Ctrl+Enter in a description), exactly like Status, Priority and Assignees already did, and each one shows its own \"Unsaved / Saving\u2026 / Saved\" marker right beside the field instead of at the bottom of the panel. The separate \"Save changes\" button is gone. Where the ticket left the choice open — inline warning versus save-on-blur — we took save-on-blur, so the panel behaves the same way throughout.",
      },
    ],
  },
  {
    version: "2.368.8",
    date: "2026-09-15",
    title: "Foreman's own delivery decisions are being measured again",
    highlights: [
      {
        kind: "fix",
        text: "Foreman judges for itself when a change is small enough to deliver and when to stop and ask a person, and it keeps a record of what actually became of each of those judgements so the thresholds behind them can be checked rather than simply trusted. That record was meant to be brought up to date every night, and in fact had not been touched since 30 August, because nothing was scheduled to do it — so more than two weeks of delivered work left no trace, and a record that quietly stops growing looks exactly like a stretch in which nothing went wrong. Foreman now updates it itself, once a day, and reports in its log both when it runs and when it fails.",
      },
    ],
  },
  {
    version: "2.368.7",
    date: "2026-09-15",
    title: "A release can no longer quietly ship older code than the release before it",
    highlights: [
      {
        kind: "fix",
        text: "Every release records the exact version of each bundled add-on it was built against. Taking that record from a machine whose copy had fallen behind rewound the add-on instead of advancing it — twice, a routine-looking maintenance change would have undone weeks of delivered fixes, including one for a background service that kept running out of memory — and nothing in the change said so, because the record names versions and never which direction they moved. Recording now refuses unless the new version is genuinely newer, and names the add-on and the reason when it is not.",
      },
    ],
  },
  {
    version: "2.368.6",
    date: "2026-09-15",
    title: "A stuck update says so instead of waiting in silence",
    highlights: [
      {
        kind: "improvement",
        text: "When an update is ready but Foreman is still finishing a ticket, it waits rather than throwing the work away — but until now that wait was silent, so a delivery service stuck behind a job that never finished looked exactly like an idle one. It now reports how long it has been waiting and what it is waiting on, and says plainly that it will not abandon the job on its own.",
      },
    ],
  },
  {
    version: "2.368.5",
    date: "2026-09-14",
    title: "Older mention notifications open the work item again",
    highlights: [
      {
        kind: "fix",
        text: "Notifications from before the link fix pointed at a page that no longer exists, so clicking an older \"you were mentioned\" alert in the bell dropdown landed on a Not Found screen. Those links have been repaired in place — every one of them now opens the work item it is about, and no notification was removed.",
      },
    ],
  },
  {
    version: "2.368.4",
    date: "2026-09-14",
    title: "Boards and chat catch up by themselves after a dropped connection",
    highlights: [
      {
        kind: "fix",
        text: "Live updates arrive over a connection that the browser silently re-opens after a network blip, a laptop waking up, or a new version being deployed — but anything that happened while it was down was never sent, so a board, chat channel or settings page could sit there quietly out of date until someone pressed refresh. Every release did this to every open tab at once. Those views now notice the connection came back and re-read what they missed.",
      },
    ],
  },
  {
    version: "2.368.3",
    date: "2026-09-14",
    title: "A ticket that explains why it isn't a duplicate now gets read",
    highlights: [
      {
        kind: "fix",
        text: "When deciding whether a new ticket duplicated an existing one, Foreman was shown only the two titles — never the ticket's own description. A report that spelled out why it was not a duplicate, with evidence, could still be closed as one within seconds. The description is now part of that decision.",
      },
      {
        kind: "fix",
        text: "A ticket Foreman previously closed as “already done” no longer counts as prior work when judging duplicates. If that verdict was wrong, every later report of the same problem was being closed against the original mistake, leaving no way to raise it again.",
      },
    ],
  },
  {
    version: "2.368.2",
    date: "2026-09-14",
    title: "Two people can add a ticket to the same project at the same moment",
    highlights: [
      {
        kind: "fix",
        text: "Creating a ticket while a teammate created one in the same project could fail outright — the second person got an error and lost what they had typed. The same clash could break a document-table import part-way through, or drop rows from a spreadsheet import with no obvious reason. Ticket numbers are now handed out one at a time, so simultaneous creates simply queue behind each other instead of colliding.",
      },
    ],
  },
  {
    version: "2.368.1",
    date: "2026-09-14",
    title: "An update arriving mid-build no longer throws the work away",
    highlights: [
      {
        kind: "fix",
        text: "When a new release arrived while Foreman was part-way through a ticket, the delivery service could exhaust its memory and stop — abandoning the build and leaving the ticket sitting in progress with nothing to show for it. Updates now wait for the build to finish, as they were always meant to, and a ticket keeps the work already done.",
      },
    ],
  },
  {
    version: "2.368.0",
    date: "2026-09-14",
    title: "Keys you can point at one project, and an Archived filter that filters",
    highlights: [
      {
        kind: "feature",
        text: "An API key can now be limited to specific projects instead of the whole organisation \u2014 the same idea as a token that only reaches certain repositories. Choose \u201CAll projects\u201D or pick the ones a key should reach when you create it. A key can only ever be narrowed this way, never widened: it still cannot reach anything its owner could not. Existing keys are unchanged and remain organisation-wide.",
      },
      {
        kind: "fix",
        text: "The \u201CArchived\u201D filter on the Issues page added archived items to the active ones instead of showing the archived ones. On a list with one archived item that looked like the filter did nothing. It now shows exactly the archived items, the way the \u201CWatching\u201D filter beside it shows exactly what you watch.",
      },
      {
        kind: "improvement",
        text: "Copy link now produces a link that names the ticket \u2014 .../issues?item=ACME-320 rather than a long internal id \u2014 so a link pasted into a message says where it goes before anyone clicks it. Links already shared keep working.",
      },
    ],
  },
  {
    version: "2.367.0",
    date: "2026-09-14",
    title: "Money you can see for your own projects, and a billing role that can bill",
    highlights: [
      {
        kind: "feature",
        text: "Finance access can now be granted for the projects somebody is actually on, rather than the whole organisation's book. The built-in Project Manager role carries it, so running a project no longer means being made an administrator with user management and audit logs attached.",
      },
      {
        kind: "fix",
        text: "The Billing Admin role could not set billed hours, which is the job it is named for. It can now, and can see the delivery screens where hours meet the phase they belong to.",
      },
    ],
  },
  {
    version: "2.366.0",
    date: "2026-09-14",
    title: "Archive a ticket, and copy a link to one from anywhere",
    highlights: [
      {
        kind: "feature",
        text: "Tickets can now be ARCHIVED \u2014 put out of the way without being destroyed. Archived tickets disappear from boards, lists, counts and search, and can be brought back from the Issues page using the new \u201CArchived\u201D toggle. Anyone who can edit a ticket can archive it, which is the point: clearing up duplicates should not require the ability to permanently delete other people's work. Deleting is unchanged and still restricted to admins.",
      },
      {
        kind: "feature",
        text: "\u201CCopy link\u201D is now on every card and row \u2014 the board, the table, the backlog and the ticket panel \u2014 not just the Issues list. Getting a shareable link to a ticket previously meant reading its internal id out of the browser's network traffic.",
      },
      {
        kind: "improvement",
        text: "A ticket link can now use the ticket's own key. /issues?item=ACME-320 opens that ticket, so a link can be typed from memory instead of copied. The internal id still works.",
      },
    ],
  },
  {
    version: "2.365.0",
    date: "2026-09-14",
    title: "API keys actually work now",
    highlights: [
      {
        kind: "fix",
        text: "An API key could be created and was then refused by every endpoint, which made it look like the key was wrong. It wasn't: nothing in the request path ever looked at it. Keys now work everywhere an org-scoped request is made.",
      },
      {
        kind: "fix",
        text: "The \u201Citems:write\u201D scope could create an item but not change one \u2014 no status, no assignee, no dates \u2014 and could not comment at all. \u201Cread\u201D could not read comments, so a key could post one and then be refused its own reply. Both now grant what their names say. Neither can delete an item; that stays a separate decision.",
      },
      {
        kind: "improvement",
        text: "Work items can now be read and updated by id without knowing which project they are in: a collection at /work-items, and the item and its comments beneath it. Previously only the project-scoped path existed, so any script had to look the project up before every write.",
      },
      {
        kind: "fix",
        text: "Restored a rendering boundary around the guided walkthrough that was dropped in a recent release. Without it the walkthrough's use of the page's URL query could stop the pages around it from being pre-rendered.",
      },
    ],
  },
  {
    version: "2.364.0",
    date: "2026-09-14",
    title: "Walkthroughs follow what your role can actually reach",
    highlights: [
      {
        kind: "improvement",
        text: "A walkthrough step can now name the permissions it needs, and steps a reader cannot reach are left out rather than sending them to a page that redirects. A walkthrough whose every step is out of reach is not offered at all.",
      },
      {
        kind: "fix",
        text: "Asking a question inside a walkthrough is offered only to people whose role can use the assistant. Where it is refused, the card now says so plainly instead of reporting a temporary problem and inviting a retry that could never succeed.",
      },
    ],
  },
  {
    version: "2.363.1",
    date: "2026-09-14",
    title: "Walkthrough answers are formatted properly",
    highlights: [
      {
        kind: "fix",
        text: "Answers to questions asked inside a walkthrough were shown as plain text, so lists, bold text and tables arrived as their raw punctuation. They now render exactly as they do in the assistant panel.",
      },
    ],
  },
  {
    version: "2.363.0",
    date: "2026-09-14",
    title: "The walkthrough points at what it is describing, and answers without leaving",
    highlights: [
      {
        kind: "improvement",
        text: "A walkthrough step can now highlight the part of the screen it is talking about: the card moves beside it, rings it, and scrolls it into view. Where a step is about a whole page, the card stays out of the way in the corner as before.",
      },
      {
        kind: "improvement",
        text: "Asking a question or sending feedback now happens inside the walkthrough card. Previously both opened the side panel, which covered the very thing the step was pointing at. Suggested questions sit beside a box you can type your own into, and anything you send reaches the same feedback queue as the rest of the product, labelled with the step you were on.",
      },
      {
        kind: "feature",
        text: "A compass in the top bar lists every walkthrough available to your organisation, so one can be revisited long after its notice was dismissed \u2014 and somebody who joined later can catch up on what changed before they arrived.",
      },
    ],
  },
  {
    version: "2.362.1",
    date: "2026-09-14",
    title: "The walkthrough card no longer hides behind the panel it opens",
    highlights: [
      {
        kind: "fix",
        text: "Asking the assistant about a walkthrough step opens the side panel, and the walkthrough card was sitting underneath it \u2014 so the action most likely to be taken hid the card that offered it. The card now moves aside while a panel is open, and sits clear of the assistant button, which had been covering the Next control.",
      },
    ],
  },
  {
    version: "2.362.0",
    date: "2026-09-14",
    title: "Be walked through what changed, inside the product",
    highlights: [
      {
        kind: "feature",
        text: "When a release adds something worth showing, the \u201cWhat\u2019s new\u201d notice now offers to walk you through it. The walkthrough takes you to each page in turn, says what to look at on your own data, and remembers where you stopped if you leave partway. At every step you can ask the assistant about what you are looking at, or send the team a question or a request \u2014 both open the assistant and feedback panels you already use, with the step you were on attached, so nothing you send needs explaining afterwards.",
      },
    ],
  },
  {
    version: "2.361.0",
    date: "2026-09-14",
    title: "Hand someone a temporary look at the product, and take it back",
    highlights: [
      {
        kind: "feature",
        text: "Administrators can issue a disposable demo account for showing a stakeholder what has just shipped, and remove it again with one command. The account is read-only by default and cannot see fee figures, so hours, pace and phase health are visible while money is not. Its password is emailed by the same path as any other invitation and is never displayed, and an address that already has an account is refused outright rather than having a password set on it. Revoking removes the account as well as the invitation, so a demo pass does not quietly become a permanent one.",
      },
    ],
  },
  {
    version: "2.360.0",
    date: "2026-09-13",
    title: "Choose which sections your sidebar shows",
    highlights: [
      {
        kind: "feature",
        text: "Settings \u2192 Navigation lets an administrator hide sections your organisation does not use, so people are not navigating past menu entries that lead nowhere for them. It is a whole-organisation choice rather than a personal preference, so everyone sees the same product. Hiding only ever takes something away: a section someone cannot already reach will not appear because it was left switched on. Overview and Settings always stay visible, so there is always a way back \u2014 including a way back to this screen.",
      },
    ],
  },
  {
    version: "2.359.0",
    date: "2026-09-13",
    title: "Set what an entry bills, on the screen where you already review time",
    highlights: [
      {
        kind: "feature",
        text: "Time tracking now has a Billed column. Anyone who can bill time can set what an approved entry charges without touching the hours that were logged, so the record of what was worked survives the decision about what to invoice. Entries nobody has decided on read \u201cas logged\u201d rather than repeating the number, and an entry billed differently shows the gap beside it. The control appears only on approved entries and only for people who can bill, and it stays available while reviewing someone else\u2019s week \u2014 which is when the decision usually gets made. Clearing the field returns the entry to billing what it logged; entering zero records a deliberate nothing.",
      },
    ],
  },
  {
    version: "2.358.0",
    date: "2026-09-13",
    title: "Bill a different number of hours than were logged",
    highlights: [
      {
        kind: "feature",
        text: "Time entries now carry billed hours separately from logged hours. Previously writing an entry down meant editing the hours themselves, which destroyed the record of what was actually worked in order to record what was charged \u2014 the two numbers are different judgements and both are worth keeping. Approving an entry still means \"these hours were worked\"; billing is a second decision taken afterwards, and only approved entries can be billed. Entries left alone bill exactly what they log, so nothing changes until someone deliberately sets a different figure. Billing zero hours is itself a decision the system records, and reads differently from never having decided.",
      },
    ],
  },
  {
    version: "2.357.0",
    date: "2026-09-10",
    title: "Attach a file to a message you send a running build",
    highlights: [
      {
        kind: "feature",
        text: "You can now attach a file \u2014 a log, a screenshot \u2014 to a message you send a build from the activity view, and the agent can open it. That last part is the whole point: the file is delivered into the working copy the agent is already running in, and the message it receives names the path, so it can simply read it. Up to three files per message, 1 MB each, because this goes into the agent's context rather than a document store; an oversized file is refused outright rather than the message being sent without it. Files can only accompany a message to a running build \u2014 approving or rebuilding has nowhere to put one, and you will be told rather than having the attachment quietly dropped.",
      },
    ],
  },
  {
    version: "2.356.0",
    date: "2026-09-10",
    title: "See when a build hands work to another agent",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman's builds sometimes delegate part of a job \u2014 to a research agent, or to a task that runs in the background. Until now the activity view showed everything those helpers did as though the main agent had done it itself, with no indication that a handoff had happened at all. Each delegation now appears as its own line, naming what was handed off and to what kind of helper, and again when it finishes or fails. It is shown at the top level rather than tucked inside the collapsed run of steps, because a handoff is where the work branches and that is worth seeing without digging. Routine housekeeping tasks are left out, and progress chatter in between is not recorded \u2014 only the start and the outcome.",
      },
    ],
  },
  {
    version: "2.355.0",
    date: "2026-09-10",
    title: "Talk to a build, and see which outside systems it used",
    highlights: [
      {
        kind: "feature",
        text: "The message box in Foreman's activity view now has a microphone, so you can dictate a note to a running build instead of typing it. Speaking your close phrase finishes the dictation and leaves the text in the box \u2014 it never sends on its own, because sending can approve work that then merges and deploys, and that should always be a deliberate press. Your browser does the transcription; in Chrome that means the audio goes to Google, the same as the assistant elsewhere in Cosmos, and the microphone button says so. The activity header also now lists any connected services a build actually used during its run \u2014 the ones it really called, not the ones merely available to it.",
      },
    ],
  },
  {
    version: "2.354.0",
    date: "2026-09-10",
    title: "Choose the model Foreman builds with, and see which one it used",
    highlights: [
      {
        kind: "feature",
        text: "Foreman's build agents always ran on one fixed model, with no way to change it and no way to find out afterwards which one a piece of work had used. Under Build behavior you can now pick the model, and how much reasoning effort to spend on each build; both apply to every agent Foreman runs, including the one that reviews its own work. Leave the effort blank and builds behave exactly as they always have. Whatever a build ran with is recorded against that build, so the activity view shows what THAT run used rather than whatever the setting happens to say today \u2014 and for builds from before this release it says plainly that it was not recorded, instead of guessing. The model box takes free text on purpose, so a newly released model can be used the day it appears rather than waiting for us to ship an update.",
      },
    ],
  },
  {
    version: "2.353.0",
    date: "2026-09-10",
    title: "Foreman's activity view now shows what commands printed, and the plan it is following",
    highlights: [
      {
        kind: "feature",
        text: "Watching a build, you could see that the agent ran a command but never what came back \u2014 the panel said as much, that it had captured the command only. It now records the output too, so a failing type-check reads as the errors it actually printed rather than a line you have to take on trust. That is usually the thing that decides whether you approve the work or send it back. Failed steps are marked as failed; no exit code is shown, because the agent framework does not report one and inventing a number would be worse than omitting it. Long output keeps its beginning AND its end, since the part that explains a failure is almost always the last few lines, and it says how much it left out. The checklist the agent is working through is also visible now, with each item marked done, in progress or still to do \u2014 previously the panel could only tell you that a list had been rewritten, not what was on it.",
      },
    ],
  },
  {
    version: "2.352.0",
    date: "2026-09-09",
    title: "The Foreman page starts drawing straight away",
    highlights: [
      {
        kind: "improvement",
        text: "Opening Foreman used to show nothing at all until your permissions had been checked and the first data had come back \u2014 the page was doing that work before it drew anything, which made the screen an operator opens most often the slowest one to appear. The heading now paints immediately and the console fills in underneath it, against a placeholder shaped like the real thing so the layout does not jump when it arrives. Nothing about what the page shows has changed. It was the only screen in the app doing this, and it was found by opening every tab of the console in a real browser and reading what the page reported about itself.",
      },
    ],
  },
  {
    version: "2.351.0",
    date: "2026-09-09",
    title: "The activity tab's message box now actually works",
    highlights: [
      {
        kind: "fix",
        text: "The message box added to Foreman's Live activity panel in the previous release could not be used. On the rare screen where it appeared it reported that it could not load what Foreman would accept, because the address it asks that question at was never wired up \u2014 and the panel itself only appeared while a build was actively running, which is precisely when its most useful commands do not apply. Both are fixed. The panel now follows whatever a worker is building, or, when nothing is running, the newest ticket that has stopped and is waiting on you. You can type a note, or a slash command: /rework to send guidance, /rebuild to start over, /approve to merge and deploy, /status and /help to see where things stand. Each command says whether it can act and why not \u2014 /approve on a ticket with no pull request explains that rather than failing silently. Notes are queued, not sent: the build reads them at its next step, and the panel says so.",
      },
    ],
  },
  {
    version: "2.350.0",
    date: "2026-09-09",
    title: "Approve stopped working on tickets that had a pull request",
    highlights: [
      {
        kind: "fix",
        text: "On a ticket Foreman had paused for review, the Approve button could sit greyed out saying \u201cNothing built yet\u201d even though the work was finished and the pull request was there to see. A ticket records several notes as it goes, and the screen read the pull request only from the most recent one \u2014 so any later note that had no reason to mention a link, such as \u201cthere were no changes to ship\u201d, made the earlier link disappear from view and left the only button that could act on the work disabled. The link and the reason are now read separately, so a note that says nothing about a pull request no longer erases one. Nothing is invented: when no pull request was ever opened, Approve still says so, because then it is true. This also covers the new /approve command in the activity tab, which decides the same way.",
      },
    ],
  },
  {
    version: "2.349.0",
    date: "2026-09-09",
    title: "Foreman's activity tab gets a real composer",
    highlights: [
      {
        kind: "feature",
        text: "The Live activity panel's plain note box is now a composer: type prose to steer a running build, or a slash command to act on one that has stopped \u2014 /rework to send guidance, /rebuild to start over, /approve to merge and deploy, /status and /help to see where things stand. Each command is enabled or refused by the server with a sentence saying why, so a control is never simply missing. Two things this deliberately gets right. It stays on screen when nothing is building, because the commands that matter most apply to a build that has stopped and is waiting on you. And /approve is refused when no pull request was ever opened \u2014 the same condition the Approve button already disables on \u2014 so the two controls for that action cannot disagree about when it works. Notes are still queued rather than sent: the build reads them at its next step, and the panel says so rather than implying a chat.",
      },
    ],
  },
  {
    version: "2.348.0",
    date: "2026-09-09",
    title: "Asking Foreman to rework a ticket could ship it instead",
    highlights: [
      {
        kind: "fix",
        text: "Foreman's Rework dialog sends notes to a build that is waiting on you, and promises to resume that build rather than start over. It also read those notes to decide what you meant \u2014 and a note that happened to read as an approval (\u201cship it\u201d, \u201capproved\u201d, \u201clgtm\u201d, or a lone thumbs-up) was taken as approval of the whole change: it merged the pull request, tagged a release and deployed, while the confirmation on screen said only that your notes had been sent. Approving deliberately goes through a button that names production and asks you to confirm; this path had no such step. Now the button you press decides what happens. Rework always means rework, whatever the note says, and the note is passed to the builder as guidance. If what you type reads like an approval, the dialog says so and points you at Approve. Approving is unchanged, and still needs its confirmation. Nothing else could reach a deploy this way: the other controls carry their intent directly rather than inferring it from text.",
      },
    ],
  },
  {
    version: "2.347.1",
    date: "2026-09-03",
    title: "Cosmo names the person it put on a ticket",
    highlights: [
      {
        kind: "fix",
        text: "Ask Cosmo to create or change a ticket and assign it to someone, and it now tells you who \u2014 \"assigned to Ryan Beatty\" rather than a 36-character id \u2014 and the ticket itself shows that person in its Assignees field. Two separate things were wrong. Cosmo was only ever handed the assignee's id, so an id was the only thing it could report back; and it set the ticket's primary assignee without adding them to the assignee list the ticket detail actually reads, so a ticket it had just assigned opened on \"Unassigned\". Tickets assigned this way BEFORE the fix now show the right name too \u2014 the person was recorded correctly all along, the screen simply was not looking them up. Assumed, and worth confirming: the assignee stored on the ticket was always the right person, so this resolves and displays it rather than changing what gets stored, and it shows whatever name your member directory holds \u2014 someone whose account name is a username appears under that username. Assignments made by hand are unchanged.",
      },
    ],
  },
  {
    version: "2.347.0",
    date: "2026-09-09",
    title: "The build activity view is now a transcript you can read",
    highlights: [
      {
        kind: "improvement",
        text: "A single build can run to a hundred steps, and the activity view listed them flat \u2014 fine for ten, unusable for a hundred. It now reads as a transcript: steps are grouped into collapsible sections by what the assistant was doing at the time (building, repairing, reviewing, checking the screen), each with a count and how it ended. Every tool step collapses to one line and opens to show what it was given and what it returned, shell commands render as a terminal block, and a header carries the step and tool counts. Long sections scroll inside their own panel rather than pushing the page around.",
      },
      {
        kind: "fix",
        text: "Secrets could appear on screen in two places in that view \u2014 in a step label built from a file path, and in the small status chip beside a section \u2014 even though the surrounding rows correctly showed them as redacted. Both are fixed at the point the text is prepared rather than at each place it is drawn, so any future addition inherits it.",
      },
    ],
  },
  {
    version: "2.346.0",
    date: "2026-09-09",
    title: "\u201cThe screen is broken\u201d and \u201cnobody looked at the screen\u201d are different answers",
    highlights: [
      {
        kind: "fix",
        text: "After making a change the assistant opens the app and checks the screen it altered. If that check could not run \u2014 it timed out, or the session died \u2014 the result was recorded as though the screen had been examined and found broken. A ticket then showed a red \u201cgate rejected\u201d against work whose type checks, linting and tests had all passed, and a reviewer had no way to tell a real visual defect from a check that never happened. The two are now recorded separately: a check that could not run reads as unproven, and only a check that ran and found a problem counts against the change.",
      },
      {
        kind: "improvement",
        text: "With one deliberate exception, found in review before release: if the check writes down a problem and only then runs out of time, that is a real finding and still counts against the change. The record is read before concluding that nobody looked \u2014 and a half-finished check can never be read as approval, only as a problem or as unproven.",
      },
    ],
  },
  {
    version: "2.345.0",
    date: "2026-09-09",
    title: "Security: two critical Next.js vulnerabilities closed",
    highlights: [
      {
        kind: "fix",
        text: "The web framework COSMOS is built on published two critical advisories, both allowing remote code execution without any login. One affects the image-resizing endpoint when handling AVIF files; the other affects Windows-hosted servers, which does not apply to this deployment. The image endpoint is reachable from the internet on every COSMOS instance, so this is the one that matters. The framework is updated to the patched release. No COSMOS code changed \u2014 this is a dependency update, and it was caught by the dependency scanner that runs on every release.",
      },
    ],
  },
  {
    version: "2.344.0",
    date: "2026-09-03",
    title: "A ticket could be rebuilt over work it had already finished",
    highlights: [
      {
        kind: "fix",
        text: "When the assistant paused a ticket after a build that changed nothing, the note it left behind did not record which branch the work was on. Asking it to continue then found no branch, so it started a fresh build instead \u2014 and setting up that build reset the branch, erasing the finished work sitting on it. The next build saw nothing had changed, paused again, and the cycle repeated. That happened to the sprint-health fix today: it was rebuilt from scratch even though the completed change already existed, and a reviewer was shown \"Nothing built yet\". The note now records the branch.",
      },
      {
        kind: "improvement",
        text: "A broader version of this fix was written and rejected before release. It would have treated any branch still differing from the main line as unfinished work \u2014 which stays true forever after a change is merged, because of how merges are recorded here. It would have picked up seventeen branches whose work had already shipped, and skipped two of the checks that exist to stop exactly that. The narrow fix above is what shipped.",
      },
    ],
  },
  {
    version: "2.343.0",
    date: "2026-09-03",
    title: "A change that had already shipped was reported as failed",
    highlights: [
      {
        kind: "fix",
        text: "Approving a change merges it and then tidies up locally. If any of that tidying failed, the whole approval was reported as a failed merge \u2014 so a reviewer could be told their change had not shipped seventy-one seconds after it had. That is exactly what happened to the sprint-health fix earlier today: it merged at 19:50 and the assistant announced a failure at 19:51, about a change already on its way to production. Once the merge succeeds it is now treated as a fact; the tidying that follows is best-effort and reported separately, and cannot retract it. A note in the code had already recorded this same problem for one of the four tidy-up steps, and it had been fixed for that one and left in place for the other three.",
      },
    ],
  },
  {
    version: "2.342.0",
    date: "2026-09-03",
    title: "An update no longer discards work that is running",
    highlights: [
      {
        kind: "fix",
        text: "Installing an update restarts the assistant, which stops anything it has underway. A guard added earlier today was meant to prevent that by asking it to finish first \u2014 and on its first encounter with real work in progress, it correctly noticed the assistant was busy, failed to record the request, and restarted anyway, discarding the build it was protecting. The failure was in how it read the database's reply: the tool it uses prints the answer and then a summary line, and the guard was comparing both together against the answer alone, so a successful request always looked like a failed one. It now reads only the answer. Verified against the live database rather than a stand-in, which is what hid the problem the first time.",
      },
    ],
  },
  {
    version: "2.341.1",
    date: "2026-09-03",
    title: "Blocked Work and Work Type Mix stay inside their cards",
    highlights: [
      {
        kind: "fix",
        text: "On Sprint Health's current-sprint board, the Blocked Work and Work Type Mix panels spilled their contents past the edge of their own cards and over the widgets beside and below them — a project with more than a handful of blocked items, or more than a few work types, ended up with two panels painted on top of each other and neither readable. Both cards now keep their list inside the card and scroll it when there is more than fits, so the card underneath stays where it belongs. The line explaining what each panel counts stays pinned at the bottom rather than scrolling out of sight.",
      },
    ],
  },
  {
    version: "2.341.0",
    date: "2026-09-03",
    title: "Twelve failed updates blamed on the network were a setting of ours",
    highlights: [
      {
        kind: "fix",
        text: "Every automatic update for weeks failed at the same step, saying it could not authenticate to the server holding part of the code. The same request, run by hand on the same machine, always worked \u2014 which pointed at an intermittent network or CDN problem, and two earlier releases went into surviving one: waiting longer between retries, and skipping the request entirely when the needed version was already on disk. Neither touched the cause. The assistant sets a git option to make its own GitHub credentials take priority, and that option was being applied to every server rather than only GitHub \u2014 so for the other server it switched OFF the credentials that were meant to be used, leaving the request with none. It is now scoped to GitHub alone. Verified on the live machine: with the old setting the request fails, with the new one it succeeds, and GitHub still behaves exactly as before.",
      },
      {
        kind: "improvement",
        text: "The earlier retry and skip-the-request changes are kept. They were mitigations rather than the fix, but they still hold: an update should not need a third-party service to be reachable in order to install a version it already has.",
      },
    ],
  },
  {
    version: "2.340.0",
    date: "2026-09-03",
    title: "Approving a change no longer fails on a version it set itself",
    highlights: [
      {
        kind: "fix",
        text: "When you approve a change that was prepared before other work landed, the assistant rebuilds it against the current code and gives it a fresh version number. It was updating that number in one of the two files that have to agree, and leaving the other on the old one \u2014 which the release checks then rejected. So every approval that needed rebuilding failed, and reported the failure as a merge problem rather than the mismatch that caused it. It now moves both together, and checks they agree before trying to merge rather than finding out afterwards.",
      },
      {
        kind: "improvement",
        text: "The assistant can now install its own updates without help. Its self-update had been failing at the same step for weeks \u2014 it asked a source-code server for a version it already had on disk, and when that server briefly refused the connection the whole update was abandoned. Because the step that fixes this only runs after the step that was failing, the fix could never install itself; each one needed a person. It now checks what it already has before asking, and completed an update end to end on its own for the first time.",
      },
    ],
  },
  {
    version: "2.339.0",
    date: "2026-09-03",
    title: "Card highlights now show on the Gantt, the dependency map and ceremony lists",
    highlights: [
      {
        kind: "improvement",
        text: "The colour you put on a card now travels to the three places it was still missing \u2014 the Gantt schedule, the dependency map, and the What-shipped and Carrying-forward lists on a sprint ceremony. A meeting that reads status off the board reads the same status off the schedule. On the two charts the colour appears as a band along the bottom edge of the bar, diamond, dot or node, because an item's outline there already means blocked, critical or enabler and a second meaning on the same edge would be unreadable.",
      },
    ],
  },
  {
    version: "2.338.0",
    date: "2026-09-03",
    title: "Right-click a backlog row, not just its hidden menu button",
    highlights: [
      {
        kind: "fix",
        text: "Right-clicking a row on the Backlog did nothing. The menu was anchored to an invisible marker rather than the row, so the only way to reach Move to sprint or Highlight was the \u201C\u2026\u201D button that appears on hover \u2014 which is undiscoverable, and unreachable on a touch screen. The whole row now opens the menu, matching the board, the table and the issues list. The \u2026 button stays for touch.",
      },
    ],
  },
  {
    version: "2.337.0",
    date: "2026-09-03",
    title: "The branch was fine. Everything that looked at it was not",
    highlights: [
      {
        kind: "fix",
        text: "A reported bug \u2014 two panels overflowing their cards on the sprint health board \u2014 was fixed correctly on the first attempt and then failed to ship three times, each time for a reason that had nothing to do with the fix. The last of those told the reviewer, in the assistant's own voice, that their branch no longer applied cleanly and needed rebuilding. It did apply cleanly: rebased onto the current code it needed only the three routine version files resolved, and it passed every check. That message was produced for ANY merge failure, whatever the failure was. It now reports what actually went wrong, and mentions a conflict only when there is one.",
      },
      {
        kind: "fix",
        text: "The underlying cause: when the assistant prepares an approved change for merging, it sets up a temporary copy of the project to check the work in. Four places create such a copy, and each has to install the project's tools into it. Three did. The fourth \u2014 the one used by approvals \u2014 never had, since the day it was written, so its type check ran with no type checker present. That is what sent the command runner looking elsewhere and let it pick up a package that merely shared the name. All four now share one routine that installs the tools AND verifies they work, and a test pairs every copy with its tools so a fifth cannot be added without them.",
      },
      {
        kind: "improvement",
        text: "A correction to an earlier release, which said all fourteen tool invocations now refuse to install anything. There were fifteen, and the one missed is the one that failed \u2014 its call was written across three lines and the test enforcing the rule only recognised the single-line form. Refusing to install was also not enough by itself: it prevents fetching a package but not running one fetched earlier, and the machine still had it. The assistant no longer uses that command runner at all; tools are located in the project or reported missing by name.",
      },
      {
        kind: "improvement",
        text: "Updating the assistant no longer interrupts work that is running. Restarting it previously stopped every task it had underway, discarding unfinished work with no record beyond a ticket that looked abandoned. Updates now ask it to finish and restart itself, waiting up to thirty minutes before falling back to the old behaviour \u2014 and saying so plainly when it does.",
      },
      {
        kind: "fix",
        text: "Updates also stopped failing when a source-code server briefly refused a connection. Ten consecutive updates were abandoned that way while the same request succeeded by hand minutes later. An update needs exactly one specific version, so when it already has it, it no longer asks at all; when it does need to ask, it keeps trying for close to four minutes rather than forty-five seconds.",
      },
      {
        kind: "improvement",
        text: "The end-to-end test comparison now says how much it actually proved. It runs the browser tests before and after a change and reports only what the change itself broke \u2014 but its first live verdict read \"35 tests compared, no regression\" when 34 of those were already failing beforehand. A test that is already failing cannot newly fail, so exactly one of the 35 could have caught anything. Every result now states how many tests were actually capable of catching a problem, and a run where none were is reported as inconclusive rather than as a pass.",
      },
    ],
  },
  {
    version: "2.336.0",
    date: "2026-09-03",
    title: "Mention notifications now tell you who was mentioned",
    highlights: [
      {
        kind: "fix",
        text: "A notification about an @-mention said \u201C@user\u201D instead of the person's name \u2014 so it told you someone had been mentioned and never who, including when it was you. Mentions of anything other than a person (a ticket, a project, a note) were worse: they arrived as a raw internal id. Notifications, chat previews, note previews, the Teams card and the assistant's own reading of a conversation all now show real names, and an unresolved reference reads as \u201C@someone\u201D or \u201C#work item\u201D rather than exposing an id.",
      },
      {
        kind: "improvement",
        text: "Seven places in the product were each doing this conversion their own way, which is why the same defect appeared in all of them. They now share one implementation, and a check keeps an eighth from drifting back \u2014 it was that check, not a search, that turned up the seventh (note previews, which said \u201C@mention\u201D). Chat notifications also make one fewer database query per message than before.",
      },
    ],
  },
  {
    version: "2.335.0",
    date: "2026-09-03",
    title: "Colour a card to call it out, and three fixes to ticket comments",
    highlights: [
      {
        kind: "feature",
        text: "Cards can now be highlighted with a colour that shows as a border, so a board can be read as a status at a glance in a meeting rather than explained row by row. Right-click any card on the sprint board or Kanban \u2014 or use the new Highlight control when editing a ticket \u2014 and pick one of six: On track, At risk, Blocked, Watching, Escalated, On hold. The border follows the item everywhere it appears: the board, the backlog, the table, the org-wide Issues list, RAID, the roadmap and the calendar. It is shared, not private, so everyone in the meeting is looking at the same picture, and the colour's meaning is on the tooltip for anyone who was not in the room when they were agreed.",
      },
      {
        kind: "improvement",
        text: "Sub-items on a ticket are now struck through once they are finished, so opening a feature shows what is left rather than a flat list. A child counts as done if it sits in a done column or has an actual end date recorded \u2014 either one is enough, which matters because the Timeline, Roadmap, Calendar and Table boards have no columns of their own to consult.",
      },
      {
        kind: "fix",
        text: "Typing an @-mention into a ticket comment repeatedly popped the person's name up on every keystroke and would not let you pick them. The suggestion list was being painted underneath the ticket panel, so a click aimed at a name landed in the comment box instead \u2014 nothing was inserted, the typed text stayed put, and the list re-opened on the next key. It also meant a mention in a comment never notified the person it named. Both are fixed, and the list now opens upward when the comment box is near the bottom of the screen instead of running off it.",
      },
      {
        kind: "fix",
        text: "A link in a comment showed its entire address, which wrapped across lines and buried the part worth reading. Links now show a short, informative label \u2014 and a link written with your own wording keeps that wording \u2014 with the full address on hover and on click. A full stop or closing bracket after a link is no longer swallowed into it.",
      },
      {
        kind: "fix",
        text: "Comments showed only the date they were posted. They now show the time as well, in your own time zone.",
      },
    ],
  },
  {
    version: "2.334.0",
    date: "2026-09-03",
    title: "The type checker that failed a release was not the type checker",
    highlights: [
      {
        kind: "fix",
        text: "The previous release made the delivery worker report what actually went wrong at the final step instead of guessing. Asked the question an hour later, the answer was that the command runner had been invoked somewhere the project's own TypeScript was not reachable \u2014 so rather than fail, it downloaded a package from the public registry whose NAME matched, and ran that. It is an abandoned package from 2016 that is not the compiler. It exited with an error, and the release step reported the result as a type error. The wrong verdict is the smaller problem: the larger one is that code from the public registry was fetched and executed on the delivery machine, during a release, chosen by a name collision. The linter, the test runner, the database tool and the web framework were all invoked the same way. All fourteen of those calls now refuse to install anything: a missing local tool is a loud failure instead of a silent substitution, and a test enforces it so the fifteenth call cannot quietly omit it.",
      },
      {
        kind: "improvement",
        text: "A correction worth stating: the previous release suggested this failure was the type checker running out of memory. That was a reasonable guess, and running out of memory is a real hazard on a codebase this size \u2014 the memory fix is kept \u2014 but it was not the cause. It took making the step carry its evidence before anyone could tell the difference.",
      },
    ],
  },
  {
    version: "2.333.0",
    date: "2026-09-03",
    title: "When delivery stops, it now tells you what actually happened",
    highlights: [
      {
        kind: "fix",
        text: "A correct, tested fix was stopped at the final step by a message that named a cause nobody had checked \u2014 and the cause was false. It reported that the main branch had moved underneath the work; it had not, the change was based on exactly the commit it was compared against, and the code passes its type check cleanly. The advisor that suggests what to do next then read that message and recommended throwing the work away and starting over. The report now states only what was observed: whether the branch moved is determined by comparing it before and after, and the type checker's own output travels with the failure.",
      },
      {
        kind: "fix",
        text: "The type checker was running without enough memory. It does not fit in the default allocation on a codebase this size \u2014 the project's own build pipelines say so and raise it explicitly \u2014 but the delivery worker builds its child environments from scratch for safety reasons, so each place that runs it has to ask for the larger allowance. One place did, the others did not, and the most likely explanation for the failure above is that it simply ran out of room. That setting now lives in one named place every future call inherits.",
      },
      {
        kind: "improvement",
        text: "When a review step crashes rather than reaching a verdict, the report now says which way it crashed \u2014 ran out of time, ran out of steps, or failed to start \u2014 and carries what it last said. Three different problems with three different fixes were all being reported as one sentence. A new check also fails the build if any code stops a piece of work while discarding the reason; it found a second instance of exactly that on its first run, fixed here too.",
      },
    ],
  },
  {
    version: "2.332.0",
    date: "2026-09-02",
    title: "Installing an update now says why the worker step failed, and retries long enough to matter",
    highlights: [
      {
        kind: "fix",
        text: "The step that brings the background worker along with an update has failed on every install, and for the first time it has said why: the connection to the plugin repository is refused for about a minute right after the application containers are replaced, then works normally. The previous release retried once after five seconds \u2014 inside that window. It now tries three times, waiting fifteen then thirty seconds, which spans the interval that has actually been measured to clear. This is not a diagnosis: when it does give up, it now also asks the address directly and records what came back, because being refused, being rate-limited, being blocked by a filter and having no route at all are four different problems with four different fixes, and the tool's own message calls all of them the same thing. The next failure should arrive already explained.",
      },
      {
        kind: "fix",
        text: "Two ways the same update could stop dead without saying anything. Reading a setting that is not configured, and looking for a tool that is not installed, both returned a failure the script treated as fatal \u2014 before it had written a single line of its log, so the only evidence would have been the update simply ending. Neither could happen on a machine already set up correctly, which is exactly why neither had ever been seen. Both now fail loudly, and name what is missing.",
      },
      {
        kind: "improvement",
        text: "The record of what happened to each piece of delivered work is being kept again. A finished, model-free job that labels every completed build \u2014 did its change merge, did a person have to edit it, was it reverted within a week \u2014 existed but had never been run, so the table it fills was empty and every threshold in the delivery system was unfalsifiable. It has now been run over the full history: 127 builds labelled, none reverted.",
      },
    ],
  },
  {
    version: "2.331.0",
    date: "2026-09-02",
    title: "A browser-test regression could be cleared by a check that never ran",
    highlights: [
      {
        kind: "fix",
        text: "The browser-test gate does not read a simple pass or fail — it runs the same tests before and after a change, and only a test that worked before and breaks after counts against it. When it finds one, it re-runs just that test on both sides to be sure it was not a fluke. The code weighing that second opinion treated \u201Cthe re-run found nothing\u201D and \u201Cthe re-run never happened\u201D as the same answer, so a genuine regression plus any hiccup in the re-run came out as a PASS \u2014 and the merge-eligibility rating then read that as clean evidence and gave the change its highest score with nothing against it. The explanation attached even said the test \u201Cdid not reproduce on a second pass\u201D, describing a run that never took place. A re-run that could not check a test now reports no verdict rather than a pass. That still never blocks a change, which is the whole design of this gate; it simply stops telling the rest of the system the change was checked and found clean.",
      },
    ],
  },
  {
    version: "2.330.0",
    date: "2026-08-30",
    title: "Seven corrections to Foreman, most of them to things that were reporting success",
    highlights: [
      {
        kind: "fix",
        text: "Installing an update has never once restarted the background worker. The step that does it runs from inside the worker it is about to restart, and stopping that worker kills it mid-line \u2014 the previous fix moved the restart command out of harm's way but not the script issuing it, so nothing changed. The evidence is a single number: the worker's process id is identical across four consecutive installs. The script now moves itself out of the way first, and the check afterwards requires a genuinely NEW process, because the old check asked only \"is it running?\" \u2014 which the instance that never stopped answers yes to.",
      },
      {
        kind: "fix",
        text: "The review queue told you Foreman was handling work that nothing was working on. Rejected builds, failed interface checks and failed test runs were grouped as \"Foreman is handling it\" \u2014 but every one of those is recorded only AFTER it has already given up trying, and nothing picks a parked ticket back up without a person. They now sit in their own group, \"Stalled \u2014 nothing is running\", and count against the limit that stops Foreman piling up work nobody has absorbed. Expect that limit to be reached sooner; that is the measurement, not a regression.",
      },
      {
        kind: "fix",
        text: "Eight reasons Foreman parks work were shown as \"Unclassified\", including one the vocabulary has always claimed to cover. A release waiting for someone to press Install was filed as a failure to ship. Two genuinely new categories were missing: a coordinated release that is BLOCKED rather than merely waiting, and a ticket that has run out of attempts.",
      },
      {
        kind: "fix",
        text: "Every instruction Foreman gave a build about tests contradicted the gate that judged them. It was told to \"add or update a test\"; the gate refuses any change that touches an existing test file and stops it for a person \u2014 never handing it back. For a bug fix, editing an existing test is the ordinary case, so bug tickets were being steered into a dead end. It is now told to ADD a test, never to modify one, and what to do when an existing test genuinely contradicts the fix.",
      },
      {
        kind: "fix",
        text: "The records used to judge whether Foreman's own limits are set correctly were counting stopped work about twice and shipped work once, and one whole measurement was reading backwards because approvals were written to a file but never to the activity feed \u2014 so \"gated changes are essentially never approved\" was an artefact of when someone last ran an import script by hand.",
      },
      {
        kind: "fix",
        text: "The dashboard strip reported only half the queue it should. It counted the questions waiting on you and not the builds Foreman had rejected and stopped working on \u2014 on this instance, 13 against 14 more \u2014 so the strip would have said \"13 waiting on you\" while Foreman's own limit was holding at 27. It now shows both, as two numbers rather than one total, because they want different things from you: a question wants an answer, a stalled build wants a decision about work that is already finished.",
      },
      {
        kind: "improvement",
        text: "A build that fixes a review comment is now re-checked for having introduced an unreliable test. That check ran once, before the fix-up round, so a test that only passes on a retry could be added during the repair and sail through everything after it. The same release adds the standard code check to the delivery plugin's own pre-merge gate, which ran the type checker and the tests but no lint at all \u2014 including the rule added last release specifically to catch a crash the type checker cannot see.",
      },
    ],
  },
  {
    version: "2.329.0",
    date: "2026-08-30",
    title: "A whole class of crash is now rejected before it can ship",
    highlights: [
      {
        kind: "improvement",
        text: "Reading a value before it exists is a mistake that runs fine until the exact moment it does not, and neither the type checker nor the test suite can see it in the delivery worker's own files. One such mistake crashed a build yesterday instead of holding it for review. The standard check for it is now enforced on the delivery plugin, where the code is clean under it \u2014 so the same mistake is rejected by the build, in a step that already runs on every change, rather than found afterwards in production. The same check reports nineteen findings elsewhere in the application; those are recorded as follow-up work rather than quietly folded into this change.",
      },
      {
        kind: "improvement",
        text: "When installing an update fails to bring the background worker along, the log now keeps the error the failing command actually printed. The previous version showed which step the update reached \u2014 useful, and on the next install it narrowed a failure to two statements \u2014 but the filter looked for words that the tools involved do not use, so it could say where something stopped without saying what it said. It now also keeps the lines a tool prints only when something has gone wrong, while still leaving out the chatter those same tools produce when everything is fine.",
      },
    ],
  },
  {
    version: "2.328.0",
    date: "2026-08-30",
    title: "Fixes for problems an audit found in the day's own work",
    highlights: [
      {
        kind: "fix",
        text: "A change that introduced an unreliable test could crash the automated build instead of holding it for review. Two improvements made earlier the same day were each correct on their own, but together one read a value before it existed \u2014 so the one check whose job is to stop an unreliable test from shipping failed outright, and the ticket became invisible until a periodic sweep recovered it. Neither the type checker nor the test suite can see this class of mistake in that file, which is why an audit of the day's combined work found it and nothing else did.",
      },
      {
        kind: "fix",
        text: "Three kinds of held work introduced earlier the same day were being reported as handled when nobody was handling them \u2014 a bug fix with no reproducing test, a browser-test regression, and a newly unreliable test. A hold whose reason the system does not recognise was being filed as \u201cbeing dealt with\u201d and hidden from your queue; it now asks for a person instead. An unrecognised hold is exactly the one somebody should look at, and the cost of being wrong that way is one extra item to read, against a ticket that quietly disappears.",
      },
      {
        kind: "fix",
        text: "The background worker's fallback for reporting status against an older database could never actually work. It omitted one newer field, but database changes apply in order \u2014 so an installation missing that field was always missing the others too, and the retry failed for the same reason as the first attempt. It now keeps only the fields that have always existed, so a field added in future cannot silently break it again.",
      },
      {
        kind: "improvement",
        text: "The check that every kind of held work carries a meaningful label now reads the delivery worker's own source rather than a record of what has happened before. A record of the past cannot contain something introduced today, so it could not fail for exactly the cases most likely to be missing. On its first run the new check found two further unlabelled cases, both from the merge step, which had simply never failed on this installation.",
      },
    ],
  },
  {
    version: "2.327.0",
    date: "2026-08-30",
    title: "Automated delivery checks the screens it changed before shipping",
    highlights: [
      {
        kind: "feature",
        text: "Before an automated change merges on its own, the browser test suite is now run twice \u2014 once against the code as it was, once against the change \u2014 and the change is held only for a test that passed before and fails after. Nothing had been running those tests before any automated change reached production. Running them as a straight pass/fail would not have worked: a third of them already fail for reasons unrelated to any change, so the gate would have been permanently red and switched off within a week. Comparing the two runs isolates what the change actually broke, and anything already failing is named in the record but does not block. Suspected breakages are re-run on both sides before anything is held, because a single sample produced eight false alarms in testing.",
      },
      {
        kind: "improvement",
        text: "A question that needs your answer now comes with the plausible answers listed, and can be answered by replying with a number. Where the choice cannot be sensibly enumerated \u2014 the answer is a name, a figure, or something only you know \u2014 the question is asked as before rather than dressed up as a multiple choice. Nothing is applied without your reply, and the message says so.",
      },
      {
        kind: "improvement",
        text: "Every held item is now labelled with what kind of hold it is, and the labels have been applied to the whole history as well as to new ones. Of 195 records, none were left unclassified. The largest group turned out to be older entries that never recorded a reason at all \u2014 counted honestly as unknown rather than guessed into a category, so the remaining numbers can be trusted.",
      },
      {
        kind: "improvement",
        text: "When installing an update fails to bring the background worker along, the log now shows which step it reached instead of only that it failed. A recent failure reported one line, gave no account of what went wrong, and then succeeded when run by hand \u2014 the evidence was being discarded at exactly the moment it existed.",
      },
      {
        kind: "improvement",
        text: "Alongside the existing recommendation, each finished change now carries an assessment of what evidence actually backs it \u2014 which checks ran, which passed, and whether anything vetoes it outright. Nothing merges differently as a result: this release only records what a stricter rule would have decided, so the rule can be compared against real decisions before it is trusted with any.",
      },
    ],
  },
  {
    version: "2.326.0",
    date: "2026-08-29",
    title: "The delivery queue says what it is actually holding",
    highlights: [
      {
        kind: "improvement",
        text: "The automated delivery console's review queue is now grouped by what each item actually needs, instead of one number over four different things. It showed everything in the review column as \u201cawaiting approval\u201d \u2014 but of the fifty items sitting there, twenty-two had never been touched by automated delivery at all (someone moved them there), only about eleven were questions anyone could answer, and the rest were the system's own verdict on its own code, which it now repairs itself. The queue is split into what is waiting on you, what delivery is handling, and what it never touched, each with its own count and each item labelled with the kind of hold it is. Nothing is hidden \u2014 every item still appears, and the list now reaches back far enough to include the oldest holds, which the previous limit was quietly cutting off.",
      },
      {
        kind: "feature",
        text: "Automated delivery now stops taking on new work when too much finished work is already waiting for you, and says so rather than simply going quiet. The limit is configurable and shown wherever the worker's status appears, because a system that has deliberately paused looks exactly like one that has died if it does not tell you which it is.",
      },
      {
        kind: "improvement",
        text: "A build that runs out of time now writes down what it learned before it is discarded \u2014 what the ticket actually requires, what it finished, what was left, which files matter, and what it would do next. A later attempt at the same ticket gets that account, marked clearly as unverified, so it does not spend its whole budget rediscovering the same dead end. Previously all of it was thrown away and the next attempt started from nothing.",
      },
      {
        kind: "improvement",
        text: "The worker keeps reporting its status when it is newer than the database it talks to, instead of going silent. During an update there is a moment when the two disagree, and the status write was being discarded without comment \u2014 so a perfectly healthy worker appeared on the console as stale, with the evidence only in the system log.",
      },
      {
        kind: "improvement",
        text: "Which reference material a build actually drew on is now recorded and shown, so it is possible to tell whether that material is used at all before anyone adds more of it.",
      },
    ],
  },
  {
    version: "2.325.0",
    date: "2026-08-29",
    title: "Automated delivery fixes its own review comments, and proves a bug was real",
    highlights: [
      {
        kind: "improvement",
        text: "When automated delivery reviews its own finished work and rejects it, it now repairs the change and re-checks it instead of putting it in your queue. Two of its checks judge a finished build \u2014 a code review of the final change, and a verification that boots the application and drives the screen \u2014 and until now either one refusing meant the work stopped and waited for a person. Looking at what was actually waiting: of the fifty items in review, only about eleven were questions anyone could answer, and seventeen were the system's own verdict on its own code, several naming the exact file and line to fix. The oldest had been waiting fifty days. It now hands that critique back to the agent that wrote the change, up to twice, and re-runs the whole check. Changes held for a human decision \u2014 anything large, touching sensitive code, or changing the database \u2014 still wait for you, and the agent is explicitly allowed to disagree with a review it believes is wrong rather than weaken a test to satisfy it.",
      },
      {
        kind: "improvement",
        text: "A bug fix must now come with a test that genuinely fails without it. The test is run twice \u2014 once with the fix removed, once with it restored \u2014 and only counts if it fails the first time and passes the second. A test that passes either way proves nothing while reading as coverage. A fix may add tests but never weaken or delete an existing one. Bug fixes without such a test are held for review rather than merged, which means a few more items to look at in exchange for not shipping fixes nobody has shown to work.",
      },
      {
        kind: "fix",
        text: "A ticket can no longer be closed as \u201calready fixed\u201d on an opinion. When an automated build produces no changes at all, that has two very different causes \u2014 the work was genuinely already done, or the agent failed to find it \u2014 and it used to be closed either way, permanently and without review. Closing now requires a test that demonstrates the reported behaviour working, which the system runs itself rather than taking the agent's word for. Without that evidence the ticket is held for a person, with the draft test attached.",
      },
      {
        kind: "fix",
        text: "Installing an update now also updates the background delivery worker, which has silently stayed on older code since several releases ago. Two separate faults were involved: one stopped the update partway through, and beneath it another aborted the whole step immediately \u2014 but only when run automatically during an install, which is why it worked every time anyone tried it by hand. The step also now takes its instructions from the version being installed rather than the one already there, so a future correction takes effect on the release that carries it instead of the one after.",
      },
      {
        kind: "improvement",
        text: "The delivery console no longer reports the background worker as out of date when it is not. It was comparing application version numbers, but the worker is a separate component whose version moves for unrelated reasons \u2014 so it regularly claimed to be behind while running exactly the right code. It now compares what is actually installed, and there is a Restart control for when it genuinely has drifted.",
      },
    ],
  },
  {
    version: "2.324.0",
    date: "2026-08-29",
    title: "The background delivery worker updates itself again",
    highlights: [
      {
        kind: "fix",
        text: "Installing a new version now updates the background delivery worker along with the application. The worker runs from its own checkout of the release, and for the last several versions that checkout refused to move: a handful of files were marked, for a separate reason, as ones the local copy should never be overwritten, and the update stopped at the first of them and gave up without saying so. The application updated, the worker did not, and the two drifted apart until someone updated it by hand. The update now clears those marks before switching versions, so the worker ends up on the version that was installed.",
      },
    ],
  },
  {
    version: "2.323.1",
    date: "2026-08-29",
    title: "The update-installation switch is reachable when you need it",
    highlights: [
      {
        kind: "fix",
        text: "The choice between automatic and manual installation was only shown once the check against the container registry had finished. If that check was slow, or failed, the page showed only its own progress message and the switch was nowhere \u2014 so the two situations where you would most want to reach it were the two that hid it. It is now shown regardless of whether the version check has finished, since it does not depend on it.",
      },
    ],
  },
  {
    version: "2.323.0",
    date: "2026-08-29",
    title: "Automated delivery activity reads as a summary, and the update switch is live",
    highlights: [
      {
        kind: "improvement",
        text: "The live activity for an automated build now reads as a summary rather than a keystroke log. It held roughly nine tool calls for every line of the agent's own reasoning, with unbroken stretches of over a hundred commands between one explanation and the next, so what the agent was actually deciding was buried in what it was typing. Explanations, your own messages to it, and outcomes stay in view; runs of commands collapse into a single line saying what that stretch of work was \u2014 \"Edited 2 files\", \"Ran 14 commands\", \"Explored 8 files\" \u2014 which opens if you want the detail. A run that changed a file always says so, however many commands surround it, and the number of steps stays visible so a long stretch still looks long.",
      },
      {
        kind: "feature",
        text: "The choice between installing updates automatically and installing them yourself, added to the Updates page in the previous version, is now actually honoured: the background delivery worker reads it each cycle, so changing it takes effect without restarting anything. On manual, a newer version is reported in the activity feed every cycle it remains uninstalled rather than announced once and forgotten \u2014 a message that scrolls away leaves an instance that is waiting looking identical to one that is up to date.",
      },
    ],
  },
  {
    version: "2.322.0",
    date: "2026-08-29",
    title: "An email address stuck after a revoked invitation can be invited again",
    highlights: [
      {
        kind: "fix",
        text: "Revoking an invitation now frees the email address even when the account behind it was created by an earlier invitation. Inviting an address, revoking it, and inviting again used to leave the address permanently unusable: the second invitation could not carry a password because the account already existed, and revoking that one did not clean up, because it was not the invitation that had created the account. Anyone in that state can now be invited again normally. Accounts are still only ever removed when nobody could be using them \u2014 anyone who has joined an organisation, signed in, chosen their own password, linked a Google or SSO identity, or been invited elsewhere is left untouched.",
      },
    ],
  },
  {
    version: "2.321.0",
    date: "2026-08-29",
    title: "Choose whether updates install themselves",
    highlights: [
      {
        kind: "feature",
        text: "The Updates page now lets you choose how a new version arrives: automatically, where the instance installs it as soon as its image is ready, or manually, where it tells you a version is waiting and does nothing until you press Install. Until now this was a property of the code with no way to see or change it, so the only way to find out which you had was to wait and watch. The setting sits with the Install button rather than in a separate area, and is shown whether or not an update is currently pending \u2014 a control you can only find during an upgrade is one you cannot find when you need it.",
      },
      {
        kind: "improvement",
        text: "Automatic installs stopped working silently for part of a day. The step that brings the background delivery worker up to a new release authenticates with a stored credential, and that file was being rewritten with the wrong ownership by an earlier step \u2014 after which the worker could no longer read it. The application updated, the worker stayed on the previous version, and the warning that said so was discarded rather than recorded. The credential is no longer rewritten by the wrong user, the specific file is named when it cannot be read, and the warning is now kept.",
      },
    ],
  },
  {
    version: "2.320.0",
    date: "2026-08-29",
    title: "Password reset emails now reach people who were invited but haven't joined yet",
    highlights: [
      {
        kind: "fix",
        text: "Password reset emails were never arriving for anyone who had been invited but had not yet accepted. The email is sent using the configuration of an organisation the person belongs to, and someone mid-invitation belongs to none, so the message fell back to a deployment-wide setting that may not be configured and failed silently. The people most likely to need a reset link \u2014 they have never signed in \u2014 were the only ones who could never receive one. Resets now fall back to the organisation that invited them.",
      },
      {
        kind: "fix",
        text: "An invitation sent to an email address that already has an account now gives instructions that can actually be followed. Previously it always said to sign in with a Google account, including for people who sign in with a password and have no Google account linked. Those invitations now say to sign in with the existing password, and link to the page for setting a new one if it has been forgotten.",
      },
    ],
  },
  {
    version: "2.319.0",
    date: "2026-08-28",
    title: "Invitation emails that never arrived, and revokes that left the address stuck",
    highlights: [
      {
        kind: "fix",
        text: "Revoking an invitation now frees the email address to be invited again. Previously a revoke removed the invitation but left behind the account it had created, and because the product never attaches an administrator-set password to an account that already exists, the next invitation to that address was sent without one \u2014 a sign-in link for a password that had just been revoked. The address was effectively spent after one attempt, with nothing to indicate it. The account is only removed when it is clearly an unused leftover of the invitation being revoked: anyone who has joined an organisation, signed in, set their own password, linked a Google or SSO identity, or been invited elsewhere keeps their account exactly as before.",
      },
      {
        kind: "fix",
        text: "Password reset failures are now recorded in the server log. A reset request deliberately returns the same response whether or not the address has an account, so that nobody can use it to discover who has one \u2014 but that silence also extended to administrators, and a reset that failed to send produced no record anywhere. Resets for people who had been invited but had not yet joined an organisation were failing this way, and the only symptom was an email that never arrived. What the requester sees is unchanged.",
      },
    ],
  },
  {
    version: "2.318.0",
    date: "2026-08-28",
    title: "Work that stalls comes back, and the console shows you why",
    highlights: [
      {
        kind: "fix",
        text: "An item whose automated build crashed was left sitting In Progress with nothing working on it, and stayed there indefinitely \u2014 one had been stuck for nearly two days. A recovery step existed to return such items to the queue, but a fault meant it had not actually run since late July. It now runs on every start-up, so stalled items come back on their own instead of quietly disappearing from the queue while still looking active.",
      },
      {
        kind: "improvement",
        text: "The delivery console's activity filters now show what they claim to. \"Errors\" previously listed only one narrow kind of failure, hiding failed releases and \u2014 since the screen-checking step arrived \u2014 its verdicts, which are the clearest signal that something would have reached you broken. Those now appear under both Errors and Parked, with their own icon, instead of being buried in the full activity list.",
      },
      {
        kind: "improvement",
        text: "When an update to the application does not fully apply, the reason is now recorded instead of discarded. A deployment could previously report success while leaving part of the system running the previous release, with the warning that said so thrown away \u2014 which turned a five-minute diagnosis into an hour of guesswork.",
      },
    ],
  },
  {
    version: "2.317.1",
    date: "2026-08-28",
    title: "Notification links open the item you were told about",
    highlights: [
      {
        kind: "fix",
        text: "Clicking a notification about a work item \u2014 a mention in a comment, a new comment on something assigned to you, or a bulk update \u2014 led to a \"page not found\" screen. An earlier attempt at this in 2.316.2 fixed the wrong thing: the link was pointed at an address that has never existed in the product, so no amount of correcting its prefix could make it resolve. Notifications now link to the item the way the rest of the app does \u2014 the same address the \"copy link\" button produces \u2014 so clicking one opens the item. Being told you were assigned something now takes you to the thing you were assigned, rather than to the workspace home page.",
      },
      {
        kind: "improvement",
        text: "Automated delivery's new screen-checking step had three faults of its own on its first real run, all now fixed. It rejected a change after correctly verifying it, because the development server it had to start left behind build files it mistook for tampering; it now distinguishes those from actual edits. When it did reject something it did not say what had changed, which made the rejection impossible to act on. And it wasted effort rediscovering that the development server needs a specific start-up flag in that environment, which it is now simply told.",
      },
    ],
  },
  {
    version: "2.317.0",
    date: "2026-08-28",
    title: "Automated delivery now looks at the screen before it ships",
    highlights: [
      {
        kind: "feature",
        text: "Until now nothing in automated delivery ever rendered a page. A change was type-checked, linted and unit-tested, then read by a reviewing agent \u2014 but no gate ever opened the app and looked at it, which is why a run of console defects (a panel reading \"unknown\", cards with no reference on them, a deployment stuck on \"queued\") passed every check and still reached you broken. When a change touches a screen, a second agent now starts the application on its own private copy of the data, signs in, drives the part of the product that changed, and judges what a person would actually see \u2014 blank panels, raw identifiers where a name belongs, dead links, errors in the browser. If it cannot run, or cannot reach a verdict, the change is held rather than shipped. You can watch it happen: the delivery console shows a \"Checking the screen\" step and the activity feed labels its work.",
      },
      {
        kind: "fix",
        text: "When an automated build finished without changing any files, the item was closed as \"already implemented\" and tagged so it would never be picked up again \u2014 and nothing checked that conclusion. At least one live bug was closed this way: a report that notification links led to a \"page not found\" screen was closed after a long build, while the fault was still there. A second agent must now show where in the code the work already exists, quoting the specific lines, before an item can be closed on that basis. If it cannot, the item goes to review for a person instead of being closed. Items that are closed this way now carry the evidence in a comment, so the reasoning can be checked rather than taken on trust.",
      },
    ],
  },
  {
    version: "2.316.2",
    date: "2026-08-28",
    title: "Notification links now open the thing you were mentioned in",
    highlights: [
      {
        kind: "fix",
        text: "Clicking a notification that said you were mentioned in a comment led to a \"page not found\" screen instead of the work item. The link was being built without the workspace name in it, so it never pointed anywhere real \u2014 which meant the fastest way to act on a mention, simply clicking it, was the one way that did not work. Mention links now open the work item directly. Notifications for mentions in notes had the same broken link and now open your notes; a note-specific link will follow once notes can be opened individually.",
      },
    ],
  },
  {
    version: "2.316.1",
    date: "2026-08-27",
    title: "Watch a build as it happens, talk to it, and wait on it less",
    highlights: [
      {
        kind: "fix",
        text: "A round of reliability fixes to automated delivery, found by testing it end to end rather than in pieces. Sending a note to a running build failed outright; the note is now delivered, and shown in the activity feed with its text rather than just a marker. Switching the worker from preview mode to live no longer leaves the items it previewed stuck and undeliverable. If the worker cannot read its own mode it now genuinely pauses, instead of continuing to deliver while reporting that it had paused. Sending a note also now requires an owner or admin, matching every other control that steers the worker.",
      },
      {
        kind: "feature",
        text: "Automated delivery no longer stops on every small ambiguity. Previously an item was either fully specified or it halted to ask a question \u2014 and most of those questions were never answered, so the work simply sat. Where a detail is genuinely minor and easily reversed, it now proceeds on a clearly stated assumption, gets built and reviewed as usual, and is then handed to you as a draft with the assumption spelled out, along with the question it was standing in for. Anything that is a product, pricing, security or data decision still waits for you, exactly as before \u2014 and work built on an assumption is never merged automatically.",
      },
      {
        kind: "feature",
        text: "You can now send a note to a build while it is still running. Until now, if you could see a build heading the wrong way, the only option was to wait for it to finish and comment on the result. A note typed into the live activity card reaches the agent at its next step and appears in the same timeline as its own work, so the record reads in order. Delivery is at the next step rather than instantly, and if the build finishes first the note waits for the next attempt on that item \u2014 the card says so rather than behaving like a chat window.",
      },
      {
        kind: "fix",
        text: "While a build was running in the cautious \u201cpreview\u201d mode, the delivery console gradually stopped reporting on itself \u2014 the activity indicator faded from live to stale, the worker count sat at zero, and a finished build lingered in the in-flight list until the next cycle. Nothing was actually wrong: the worker simply had no opportunity to report while it was busy. It now reports every minute throughout a build, and once more the moment one finishes, so what you see keeps pace with what is happening.",
      },
      {
        kind: "feature",
        text: "The live activity feed now shows the whole build, not just part of it. When automated checks fail a repair pass runs, and before anything is proposed a separate reviewer reads the final change \u2014 neither used to appear, so the feed went quiet exactly where the decisions get made. Both now appear in the same timeline, labelled, in the order they happened. Picking up a parked item after you comment is shown as its own attempt rather than being folded into the original build.",
      },
      {
        kind: "improvement",
        text: "The delivery console now states which mode the worker is running in. A worker that is paused, or previewing without making changes, correctly shows no active builds \u2014 which previously looked identical to a broken worker. It also warns when the background worker is running older code than the application itself, a mismatch that was previously invisible and took real time to diagnose.",
      },
    ],
  },
  {
    version: "2.313.0",
    date: "2026-08-27",
    title: "Watch an automated build as it happens",
    highlights: [
      {
        kind: "feature",
        text: "The delivery console now shows a live activity card for whatever is being built right now — each step as the agent takes it, including the file it read or the command it ran. Until now a build was picked up, went quiet, and produced a result an hour later with nothing in between. The card appears only while something is building, and keeps up incrementally so leaving it open is cheap.",
      },
      {
        kind: "fix",
        text: "Installing an update now also brings the delivery worker up to that release. The worker runs outside the application, so it used to keep running the previous version's code indefinitely after an update — quietly, while everything reported success. It now moves to the exact code the release was built from, checks it landed before restarting, and says so loudly if it could not.",
      },
    ],
  },
  {
    version: "2.312.0",
    date: "2026-08-27",
    title: "You can see what an automated build is doing while it runs",
    highlights: [
      {
        kind: "feature",
        text: "An automated build used to be a black box: it was picked up, then nothing, then a result an hour later — with no way to tell a healthy build from a stuck one, or to notice it heading the wrong way before it produced anything. Each step it takes is now recorded as it happens, with file paths and commands, and can be read back while the build is still running.",
      },
      {
        kind: "improvement",
        text: "Anything sensitive is stripped and long output is trimmed before a step is recorded, so the activity view is safe to read and stays quick to load.",
      },
    ],
  },
  {
    version: "2.311.0",
    date: "2026-08-27",
    title: "Parked work can be picked back up, and turning a plugin off now means it",
    highlights: [
      {
        kind: "fix",
        text: "When Foreman paused a ticket to ask a question, the time it spent waiting for an answer counted against the time limit for the work itself. Anything left overnight came back with its budget already spent and stopped immediately, so answering a question could not actually get the work moving again. Waiting time no longer counts against it.",
      },
      {
        kind: "fix",
        text: "Turning a plugin off in Settings hid it from the menu but left its screens reachable for anyone who still had the address. Switching it off now genuinely blocks it.",
      },
      {
        kind: "improvement",
        text: "The Plugins screen could report a version that had not been current for months, and organisations could sit on an old one indefinitely. Versions are now recorded as each release is picked up, so what you see is what is running.",
      },
    ],
  },
  {
    version: "2.311.0",
    date: "2026-08-26",
    title: "A dropdown no longer takes its dialog down with it",
    highlights: [
      {
        kind: "fix",
        text: "While a dropdown was open in a dialog — the Type or Project picker in Submit feedback, say — a click that didn't land on an option closed the whole dialog rather than just the dropdown, discarding anything half-written in it. The click now belongs to the dropdown: the list closes and the form stays exactly as you left it, so you can pick a Type and a Project and submit in one pass.",
      },
    ],
  },
  {
    version: "2.310.0",
    date: "2026-08-26",
    title: "Auto-triage actually asks the AI now, and says so when it can't",
    highlights: [
      {
        kind: "fix",
        text: "Auto-triage was classifying every item with its simple keyword fallback instead of the AI, because the request was sent without Foreman's account attached and quietly failed. Tickets came out with a generic rationale and no acceptance criteria, which is also what the build agent then had to work from. It now uses Foreman's account, and when a classification genuinely can't reach the model it records the reason instead of discarding it.",
      },
      {
        kind: "fix",
        text: "Running auto-triage twice at once \u2014 a double-click, or re-trying after the page appeared to time out \u2014 created two work items for the same piece of feedback. A run now refuses to start while another is already going for that organisation, and says that is why.",
      },
    ],
  },
  {
    version: "2.309.0",
    date: "2026-08-26",
    title: "Foreman stops vouching for numbers it never measured",
    highlights: [
      {
        kind: "fix",
        text: "Foreman's delivery screen was reporting that its planning engine agreed with what actually shipped, and offering that as grounds for letting the engine run unsupervised \u2014 based on a log that had recorded nothing for four weeks. Agreement was being inferred from an absence of disagreements that nobody had looked for. The screen now says when nothing was recorded, and withholds the claim rather than making it.",
      },
      {
        kind: "fix",
        text: "Auto-triage was refusing to run at all. Its check for a connected AI account looked only at the organisation's provider, while the work is done by Foreman's own account \u2014 so an organisation that had connected Claude for Foreman and nothing else was turned away every run. The previous release fixed the same confusion on the settings page but not in the worker behind it, which briefly made things worse: the page reported ready and enabled the control while nothing behind it would run.",
      },
      {
        kind: "improvement",
        text: "The delivery screen now warns, with the reason, when Foreman is failing to record its history, and reports whether that history has been altered since it was written \u2014 distinguishing a record nobody touched from one that was never written, which are different facts.",
      },
      {
        kind: "fix",
        text: "The instructions Foreman gives its build agent were written in July and never revisited, so they described where the code used to live and wrongly claimed a class of tests could not be run. They are rewritten, now refresh themselves whenever Foreman restarts, and a build fails if they ever again refer to a file that does not exist.",
      },
    ],
  },
  {
    version: "2.308.0",
    date: "2026-08-26",
    title: "Add-on versions, and applying an upgrade that has not happened yet",
    highlights: [
      {
        kind: "fix",
        text: "An add-on could report an old version number indefinitely. Each one carries its version in two places, and nothing kept them in step \u2014 so when they drifted, the upgrade step for every release after that point silently never ran, and the Plugins screen kept showing the old number. Nothing failed; it simply stopped happening. The version is now stamped in one place when the add-on is packaged, so the two cannot disagree.",
      },
      {
        kind: "feature",
        text: "Administration \u2192 Updates now lists your add-ons, which organisations are on the current version, and offers to apply the upgrade to the ones that are not. This does not change your installed version \u2014 it runs each add-on's own upgrade step for organisations that have not reached it yet, which otherwise waits until somebody happens to open that add-on.",
      },
    ],
  },
  {
    version: "2.307.0",
    date: "2026-08-26",
    title: "Foreman's Claude connection is recognised where it is actually used",
    highlights: [
      {
        kind: "fix",
        text: "Feedback automation told administrators to connect Claude for Foreman while it was already connected and working, and kept the auto-triage toggle greyed out. The connection was fine; the page was asking a component that had never been told about it. The banner and the toggle now reflect the real connection.",
      },
      {
        kind: "fix",
        text: "The same fault silently disabled both feedback intake judges \u2014 duplicate detection and the security review. They are designed to stand down rather than guess when no AI provider is available, so they reported nothing wrong while never running. They now see the connection and run.",
      },
    ],
  },
  {
    version: "2.306.0",
    date: "2026-08-26",
    title: "Foreman's delivery history starts recording again \u2014 and can now prove it wasn't edited",
    highlights: [
      {
        kind: "fix",
        text: "Foreman had not recorded a single step of its delivery history since 28 July. Two columns were missing from the database, so every write failed \u2014 and because history recording is deliberately unable to interfere with delivery, the failures were swallowed and the screens simply showed nothing. Anything that read that history, including the convergence and cost figures and the dry-run evidence added in the previous release, was reporting on an empty table rather than on no activity. Recording resumes when this release is applied; the four weeks in between cannot be recovered.",
      },
      {
        kind: "improvement",
        text: "Each recorded step now carries a fingerprint of its own contents and of the step before it, so altering, reordering or deleting anything in Foreman's history invalidates every step that follows. A new check reports an intact history, a missing step and an altered step as three different answers \u2014 never as one word \u2014 so \u201cnothing was recorded here\u201d can no longer be mistaken for \u201cnothing was changed here\u201d.",
      },
      {
        kind: "improvement",
        text: "If Foreman ever fails to record a step of its history again, it now says so \u2014 the failure is written to the activity feed as an error, and the delivery screens report whether recording is keeping up with the work the daemon is actually doing. Previously a recording failure and an ordinary quiet period looked identical, which is why the outage above went unnoticed for four weeks.",
      },
      {
        kind: "improvement",
        text: "Each run of the delivery loop also records the pull request it produced alongside the commit, so a completed piece of work can be traced to exactly what it changed. The link is never overwritten once known, so a ticket that pauses a second time keeps it.",
      },
    ],
  },
  {
    version: "2.305.0",
    date: "2026-08-26",
    title: "A rehearsal now leaves a record",
    highlights: [
      {
        kind: "fix",
        text: "Running Foreman in its safe rehearsal mode recorded nothing at all, so the delivery card stayed empty while work was happening and there was no way to tell an idle system from a busy one. Rehearsals are now recorded and clearly marked.",
      },
      {
        kind: "improvement",
        text: "Rehearsals are kept out of the delivery figures. A rehearsal never ships by design, so counting it would have made the success rate look worse the more carefully you tested. The card reports how many rehearsals ran, separately, and says why they are excluded.",
      },
    ],
  },
  {
    version: "2.305.0",
    date: "2026-08-26",
    title: "Bring a trial balance in from your bookkeeping system",
    highlights: [
      {
        kind: "feature",
        text: "Accounting \u2192 Import takes a trial balance exported from your bookkeeping system and brings it into the ledger, so the reports here agree with the books they came from. The ability to do this existed but had no screen, which meant it could only be done by a developer.",
      },
      {
        kind: "improvement",
        text: "Nothing posts until you have seen what it would do. The preview shows the adjustment per account, anything left over that would land in Opening Balance Equity, and whether the file you sent balances at all \u2014 and the figures you approve are the figures that post, because the preview and the posting ask exactly the same question.",
      },
    ],
  },
  {
    version: "2.304.0",
    date: "2026-08-26",
    title: "Connect GitLab to Foreman from the console",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman's Connections settings now offer GitLab alongside GitHub, so the plugin repositories hosted there can be given a read-only token. Until now only GitHub could be connected, which left the plugin releases card comparing against copies that had stopped being updated.",
      },
      {
        kind: "improvement",
        text: "The connection form checks the token against GitLab before saving it, and explains the common mistake up front: a deploy token looks like the right credential but only works for cloning, not for reading project details.",
      },
    ],
  },
  {
    version: "2.303.1",
    date: "2026-08-26",
    title: "Connecting Claude to Foreman now actually enables Foreman",
    highlights: [
      {
        kind: "fix",
        text: "Connecting Claude to Foreman left the auto-triage and autonomous-delivery switches greyed out, with a message asking you to connect Claude for Foreman \u2014 which you had just done. Foreman keeps its own model connection, separate from the organisation-wide one, and the switches were checking the organisation's rather than Foreman's. They now recognise Foreman's own connection.",
      },
    ],
  },
  {
    version: "2.303.0",
    date: "2026-08-26",
    title: "Foreman has a rollout stage you can set, and it starts safe",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman's delivery daemon now has a rollout stage \u2014 paused, dry, or live \u2014 set from the Foreman console instead of a setting only reachable on the server. Dry runs the whole decision path (deciding what to build, spotting duplicates, running checks, reviewing the result) while writing nothing and shipping nothing, so the behaviour can be watched before anything is trusted to it.",
      },
      {
        kind: "improvement",
        text: "The stage starts at dry, and can only ever make Foreman safer: a server-side override can force dry, but nothing in the settings can force it to ship. Turning autonomous delivery on therefore no longer ships anything on its own \u2014 the stage has to be set to live deliberately.",
      },
      {
        kind: "fix",
        text: "A settings table Foreman relies on was never created by any migration \u2014 it existed only where it had been made by hand, so deploy-cadence settings were broken on any freshly set-up instance. The migration now creates it, and leaves existing installations untouched.",
      },
      {
        kind: "improvement",
        text: "The plugin releases card now reads each plugin from wherever it actually lives rather than assuming one host, so the version comparison it shows is accurate again.",
      },
    ],
  },
  {
    version: "2.302.0",
    date: "2026-08-26",
    title: "Foreman can show you whether anyone is actually reviewing its work",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman's delivery console now reports how long a paused ticket waits before a person responds to it, and how many have been waiting more than two weeks. When Foreman stops and asks for a human decision, you can finally see whether those questions are being answered or quietly piling up.",
      },
      {
        kind: "improvement",
        text: "The delivery card also records which individual check decided a build's outcome \u2014 type-checking, linting or tests \u2014 and whether each one actually ran. A check that was skipped no longer looks the same as a check that passed.",
      },
      {
        kind: "fix",
        text: "Foreman no longer parks a good change because a test failed once by chance. A suspect test is now re-run several times before its result is allowed to block anything.",
      },
    ],
  },
  {
    version: "2.301.0",
    date: "2026-08-26",
    title: "An API key that can run checks and nothing else",
    highlights: [
      {
        kind: "fix",
        text: "Scheduled runs of the automated checks could not actually be triggered by an API key \u2014 the permission the endpoint required was not one any key could be granted, so a key created for a scheduler would have been refused every time.",
      },
      {
        kind: "improvement",
        text: "There is now a \u201crun checks\u201d scope that grants exactly that and nothing else \u2014 not even read access. A key left on a scheduler can trigger the checks, but cannot browse the organisation or change which plugins are switched on.",
      },
    ],
  },
  {
    version: "2.300.0",
    date: "2026-08-26",
    title: "Automated checks that run on their own",
    highlights: [
      {
        kind: "feature",
        text: "Automated checks can now be run on a schedule rather than only when somebody happens to open the right page. Without it a flag list is accurate as of the last time anyone looked \u2014 a problem that started on Tuesday raises nothing until someone visits, and one that has since been fixed keeps its flag up just as long.",
      },
      {
        kind: "improvement",
        text: "One misbehaving check cannot stop the others. Each is run separately and a failure is reported rather than hidden, so a check that quietly stopped working is visible instead of looking like a clean run with nothing to report.",
      },
    ],
  },
  {
    version: "2.299.1",
    date: "2026-08-26",
    title: "Open tickets no longer told how they turned out",
    highlights: [
      {
        kind: "fix",
        text: "Hovering a ticket on the Timeline could say \u201c31d ahead of plan\u201d or \u201cSlipped 5d late\u201d for work that had not finished \u2014 it was reading today as if it were the completion date. Early and late are verdicts on finished work, so an open ticket now simply tells you where it stands: \u201c31d left\u201d, \u201cDue today\u201d, or \u201c5d past due\u201d in red. Once it completes you get the verdict: \u201cFinished 5d early\u201d, \u201cFinished 5d late\u201d or \u201cFinished on plan\u201d.",
      },
    ],
  },
  {
    version: "2.299.0",
    date: "2026-08-25",
    title: "Clearing flags one project at a time",
    highlights: [
      {
        kind: "improvement",
        text: "An automated check that examines a single project can now clear only that project's flags. A check knows what is wrong in what it just looked at, so without this it would read every other project's flag as \u201cno longer a problem\u201d and clear it \u2014 which looks identical to the flags correctly resolving themselves.",
      },
    ],
  },
  {
    version: "2.298.0",
    date: "2026-08-25",
    title: "Flags: a standing list of what needs attention",
    highlights: [
      {
        kind: "feature",
        text: "Automated checks can now raise a flag that stays up until the situation behind it actually changes. A notification tells one person once and is gone the moment they read it; a flag is visible to everyone, carries a severity, and can be traced back to the rule that raised it \u2014 so \u201cthis project is over its fee\u201d is something the team can still see next week.",
      },
      {
        kind: "improvement",
        text: "Flags clear themselves. When the condition that raised one stops being true, the flag is marked resolved rather than deleted, so you can still see that it happened and whether it has come back. Dismissing a flag sticks: a check that keeps finding the same thing will not re-raise something you have already judged to be fine.",
      },
    ],
  },
  {
    version: "2.297.0",
    date: "2026-08-25",
    title: "Work in progress no longer claims to have finished early",
    highlights: [
      {
        kind: "fix",
        text: "A ticket that had started but not finished showed GREEN to the right of its bar \u2014 the Timeline was reading the gap between today and the due date as \u201cfinished ahead of plan\u201d for work that had not finished at all. Green and red are now only ever drawn from dates that actually happened: a real start, and a real completion. Until a ticket completes, the time it still has left is drawn plainly, in the bar\u2019s own colour.",
      },
      {
        kind: "improvement",
        text: "A ticket that is overdue and still running now simply shows its bar growing past the end of its planned span, rather than being coloured. Nothing is claimed about how late it finished until it finishes.",
      },
      {
        kind: "improvement",
        text: "The Enablers lens has been removed from the Timeline, along with the hatching and dashed outline it controlled \u2014 it took up space in the lens row without earning it. Enabler work is unaffected everywhere else: you can still filter a board by category, the delivery dashboard still reports on it, and hovering a bar still shows its Enabler tag.",
      },
    ],
  },
  {
    version: "2.296.2",
    date: "2026-08-25",
    title: "The Timeline always shows planned against actual",
    highlights: [
      {
        kind: "improvement",
        text: "The Timeline now always shows each ticket\u2019s planned dates against what actually happened. The \u201cPlan drift\u201d toggle is gone \u2014 it is not an optional view of a Gantt, it is what a Gantt is for. A ticket planned for 28 Jul to 25 Sep that actually began on 11 Aug used to draw a single solid bar from 11 Aug to today and nothing else, unless you knew to switch a lens on; it now shows the late start in red to the left of the bar and the remaining planned time in green to the right, every time. Tickets that are running to plan look exactly as they did, because a mark only appears where the plan and the actuals disagree.",
      },
    ],
  },
  {
    version: "2.296.1",
    date: "2026-08-25",
    title: "The Timeline no longer invents dates for tickets that have none",
    highlights: [
      {
        kind: "fix",
        text: "A ticket with no start date, no due date and nothing actually started was still drawn on the Timeline as an ordinary week-long bar \u2014 built from its creation date plus seven days, neither of which anyone entered. It looked exactly like a real plan. Those tickets now show a small hollow marker labelled \u201cNo dates\u201d instead, so an invented week can never be mistaken for a schedule. Tickets that have any real date keep their bar.",
      },
    ],
  },
  {
    version: "2.296.0",
    date: "2026-08-25",
    title: "Updates that ship without a new version number",
    highlights: [
      {
        kind: "improvement",
        text: "Update checking can now tell you when your current version has been rebuilt — a plugin release ships under the same version number as the core it runs on, so those updates were previously invisible and had to be applied by hand.",
      },
    ],
  },
  {
    version: "2.295.0",
    date: "2026-08-24",
    title: "Past work keeps its cost when people move on",
    highlights: [
      {
        kind: "improvement",
        text: "Historical reports can now include the pay rates of people who have since left. Without it, a finished project's labour cost would shrink as its team moved on, quietly improving the margin on work nobody was still doing.",
      },
    ],
  },
  {
    version: "2.294.0",
    date: "2026-08-24",
    title: "Account-level figures behind the statements",
    highlights: [
      {
        kind: "improvement",
        text: "Reports and plugins can now read what sat in each individual account over a date range, drawn from the same postings the Profit & Loss and Balance Sheet use — so a ratio built on two accounts always agrees with the statements it came from.",
      },
    ],
  },
  {
    version: "2.293.0",
    date: "2026-08-24",
    title: "Bring your bookkeeping figures into the ledger",
    highlights: [
      {
        kind: "feature",
        text: "Import a trial balance from your accounting package — paste the CSV export or type the figures in — and Cosmos posts the one adjusting entry that brings its ledger into line. Profit & Loss, Balance Sheet and Trial Balance then reflect it immediately.",
      },
      {
        kind: "feature",
        text: "Every import previews first: what each account moves from and to, and what the balancing figure would be, before anything reaches the books.",
      },
      {
        kind: "improvement",
        text: "Re-importing a corrected file for the same period posts only the difference, so fixing a figure does not double it.",
      },
    ],
  },
  {
    version: "2.292.0",
    date: "2026-08-23",
    title: "Pay rates remember when they changed",
    highlights: [
      {
        kind: "improvement",
        text: "A change to someone's pay rate now applies from the day you make it. Until now it applied to everything they had ever logged, so entering a raise quietly restated labour costs and margins on work that was already finished and reported.",
      },
      {
        kind: "improvement",
        text: "Pay run previews and project margins cost each hour at the rate that was in force the day it was worked, so a period that straddles a raise splits correctly instead of being priced entirely at the new rate.",
      },
    ],
  },
  {
    version: "2.291.1",
    date: "2026-08-18",
    title: "Milestones that finished early now show it, and the plan is hoverable",
    highlights: [
      {
        kind: "fix",
        text: "Milestones only showed their drift when they were LATE. One that finished ahead of its planned date was drawn off the left edge of the chart and clipped away, so it looked as though early milestones simply did not drift. Both directions now appear \u2014 green when a milestone was pulled in, red when it slipped.",
      },
      {
        kind: "improvement",
        text: "With Plan drift switched on, you can now hover the faded plan itself \u2014 the shadow beside a bar, or a milestone\u2019s planned diamond and the line showing how far it moved \u2014 and get the same date card you get from the bar. Previously only the solid bar responded, which meant the part you point at to ask \u201chow far off was this?\u201d was the one part that ignored you.",
      },
    ],
  },
  {
    version: "2.291.0",
    date: "2026-08-18",
    title: "The timeline says ahead or behind, and says it once",
    highlights: [
      {
        kind: "feature",
        text: "Plan drift on the Timeline now uses one colour scale: green means ahead of plan, red means behind it. Amber is gone \u2014 it used to mean \u201cstarted late\u201d while red meant \u201cfinished late\u201d, so the colour of a mark answered two different questions and could not be read at a glance. A mark is striped where it lies over the solid bar and a soft shadow where it sits beside it, so you can always tell the plan from the work that actually happened.",
      },
      {
        kind: "improvement",
        text: "Bars are now coloured by the kind of work rather than by individual type: purple for epics and features, blue for stories, tasks, sub-tasks and bugs, orange for milestones. Previously only five types had a colour and everything else fell through to green \u2014 the same green that means ahead of plan.",
      },
      {
        kind: "feature",
        text: "Milestones show their drift. A milestone is a date, not a span, so it drifts by moving: you see a faded diamond where it was planned, a solid one where it actually landed, and a line between them coloured by which way it went. Milestones that landed on their date show nothing extra.",
      },
      {
        kind: "fix",
        text: "The Blocked lens now outlines blocked work that has already started \u2014 which is most blocked work. It only ever outlined tickets that had not begun, so the highlight was missing exactly where it was needed and the only clue was that everything else dimmed.",
      },
      {
        kind: "fix",
        text: "Turning on several Timeline lenses at once no longer fades bars almost to nothing. Each lens used to multiply the last, so four together left work at well under one percent opacity \u2014 still on the chart, impossible to see.",
      },
      {
        kind: "feature",
        text: "Moving a ticket into In Progress or Done now asks about all four of its dates at once \u2014 planned start, planned end, actual start and actual end \u2014 instead of only the one the move happened to record. Moves into any other column no longer interrupt you at all.",
      },
      {
        kind: "feature",
        text: "A parent can no longer be marked Done while its children are still open. The move is refused and names the work that has to finish first, so a parent can never report itself complete over unfinished children. The old prompt offering to drag a parent forward when a child overtook it has been removed.",
      },
      {
        kind: "improvement",
        text: "New tickets now require a planned start and end date. Without them a ticket can never appear on the Timeline, and there is nothing for its actual dates to be measured against. Tickets created before this change keep their empty dates until you set them.",
      },
    ],
  },
  {
    version: "2.290.3",
    date: "2026-08-17",
    title: "Blocked Work and Work Type Mix were squashed into unreadable slivers",
    highlights: [
      {
        kind: "fix",
        text: "On a desktop screen the two newest Sprint Health widgets rendered as tiny overlapping boxes in the bottom corner instead of full cards — the panels worked, but nobody could read them. They had never been given a position in the board's grid layout, so they were dropped into a default one-cell slot on top of each other. Both now sit in a full-width row of their own at every screen size.",
      },
    ],
  },
  {
    version: "2.290.2",
    date: "2026-08-13",
    title: "Board move prompts now appear",
    highlights: [
      {
        kind: "fix",
        text: "When a board move recorded an actual start or finish date, the prompt offering to correct it never appeared \u2014 the move saved correctly, but the question was silently lost. It now opens as intended. If one move raises two questions \u2014 bringing a parent forward as well as confirming a date \u2014 they are asked one at a time rather than stacking on top of each other.",
      },
    ],
  },
  {
    version: "2.290.1",
    date: "2026-08-15",
    title: "Board dates you can trust, and correct",
    highlights: [
      {
        kind: "fix",
        text: "Moving a ticket on a board no longer records a start date it should not. The rule that decided whether a move meant \u201cstarted\u201d or \u201cfinished\u201d was guessing from the column\u2019s name, so a board with a column called Review recorded work as starting the moment a ticket reached review, and a Done column named something else \u2014 Shipped, say \u2014 never recorded a finish at all. Both now use the column\u2019s configured category.",
      },
      {
        kind: "feature",
        text: "When a move does record an actual start or finish, you are now asked whether that date is right. Catching a board up days after the work happened used to stamp everything with today\u2019s date and leave no way to correct it; you can now set the real date there and then, or keep today and move on.",
      },
      {
        kind: "feature",
        text: "If a ticket moves ahead of its parent \u2014 a sub-task reaching In Progress while its parent sits in Backlog \u2014 you are offered the chance to bring the parent forward too. Nothing is moved without asking, and a ticket moving backwards never drags its parent with it.",
      },
      {
        kind: "improvement",
        text: "Every date change on a ticket is now recorded in its history, including dates the system fills in for you. Previously the history tracked status, sprint, assignee and type but no dates at all, so a date that changed unexpectedly left no trail to follow.",
      },
    ],
  },
  {
    version: "2.290.0",
    date: "2026-08-14",
    title: "Blocked work and increment objectives on Sprint Health",
    highlights: [
      {
        kind: "feature",
        text: "Blocked work: what is stuck, what it is waiting on, and how long it has stood — longest first, because the oldest block has cost the most and is least likely to resolve itself. Both link directions count: “A is blocked by B” and “B blocks A” state the same fact, and which one exists just depends on which issue you were looking at when you made the link.",
      },
      {
        kind: "improvement",
        text: "The age is measured from when the block was RECORDED, and the panel says so rather than implying it knows when work actually stopped. Blocking links pointing at work that is already finished are not counted as impediments, but the number of them is shown — invisible clutter is what makes the real blocks hard to see.",
      },
      {
        kind: "feature",
        text: "Increment objectives, under Across time → By increment: how many committed objectives are met and the average progress, with stretch objectives listed but held OUT of that figure. Stretch objectives are deliberately not part of the commitment — averaging them in punishes the teams who surface upside, and is the most common way a PI report reads worse than the increment actually went.",
      },
    ],
  },
  {
    version: "2.289.0",
    date: "2026-08-14",
    title: "Carryover and predictability on Sprint Health",
    highlights: [
      {
        kind: "feature",
        text: "Carryover: what rolled from one sprint into the next, shown on both sides of the move — what a sprint inherited and what it failed to finish. Work sent back to the backlog is NOT counted: that is descoping, which the scope-change panel already reports, and conflating the two would flatter a team that keeps dropping work while punishing one that keeps honouring it.",
      },
      {
        kind: "feature",
        text: "The tickets that slipped more than once are called out separately. One slip is a sprint that ran long; the same ticket slipping three sprints running is something nobody is actually working on, and that is the conversation worth having.",
      },
      {
        kind: "feature",
        text: "Predictability: how much of its commitment the team keeps on average, and how much that varies. It is built from commitment rather than velocity, because hitting the same point total every sprint while finishing a different half of what was promised is consistency, not predictability. It stays silent until five sprints have closed with something committed, and says how many it has — this is a number that gets quoted at people.",
      },
    ],
  },
  {
    version: "2.288.4",
    date: "2026-08-14",
    title: "A team's sprint review reports that team's sprint",
    highlights: [
      {
        kind: "feature",
        text: "Choosing a team on a Sprint Review / Retro board now scopes the whole review, not just capacity: story points, completion, items delivered, what shipped and what carries forward all count that team's work. A lead can read their own numbers to their own team without subtracting the rest of the project in their head.",
      },
      {
        kind: "improvement",
        text: "A team's work is what its members are assigned, the same rule the board filters and capacity planning already use — so every panel on the board counts the same people.",
      },
    ],
  },
  {
    version: "2.288.3",
    date: "2026-08-14",
    title: "Sprint ceremony boards can belong to a team",
    highlights: [
      {
        kind: "feature",
        text: "The Sprint Planning and Sprint Review / Retro boards now run a ceremony for one team. Give a board a team and it becomes that team's ceremony — it names whose it is and offers no picker, so nobody retargets another squad's board by accident. A board with no team lets you choose, opening on the team you lead.",
      },
      {
        kind: "improvement",
        text: "Capacity on a team's board counts that team's people and that team's committed work together, so headroom never measures one squad's hours against the whole project's commitment.",
      },
      {
        kind: "fix",
        text: "Starting and closing a ceremony is the facilitator's job, but the button was shown to everyone — a team member who pressed it got a permission error in front of the room. It now appears only for people who can run a sprint. Everyone else still reads the ceremony's state and still adds notes and action items, which is the point of a retro.",
      },
      {
        kind: "fix",
        text: "The control to delete your own retro note was invisible until you happened to move the pointer over the note. It is now visible, and still quiet enough not to compete with the note itself.",
      },
    ],
  },
  {
    version: "2.288.2",
    date: "2026-08-13",
    title: "One “Across time” tab, with a sprint / increment toggle",
    highlights: [
      {
        kind: "improvement",
        text: "“Trend across sprints” and “PI rollup” were two tabs asking the same question at two altitudes, so anyone wanting both had to remember which tab held which. They are now one tab — Across time — with a By sprint / By increment toggle. The scope is the variable, not the destination, and sprint stays the default because that is the cadence teams actually run on.",
      },
      {
        kind: "improvement",
        text: "Switching to By increment shows the increment rollup rather than re-pointing the sprint panels at Program Increments. A PI holds no work items of its own, so a throughput bar for one reads zero and a cycle time over one is empty — those panels would render perfectly and tell you something untrue.",
      },
    ],
  },
  {
    version: "2.288.1",
    date: "2026-08-13",
    title: "Times shown on screen follow your own clock",
    highlights: [
      {
        kind: "fix",
        text: "Timestamps such as an API key's \"last used\", when an allow-list entry was added, when a report last ran and when a ceremony was closed are shown in your own time zone. Previously they were formatted using whatever locale and zone the server happened to run in, which could disagree with your browser and make a page fail to load. They now appear briefly in a fixed form and settle to your local time a moment later, without the page breaking.",
      },
    ],
  },
  {
    version: "2.288.0",
    date: "2026-08-13",
    title: "Sprint Health now shows what you committed to, and what changed after",
    highlights: [
      {
        kind: "feature",
        text: "Commitment and scope change, per sprint: how much of the plan you kept, plus what was pulled in or pushed out after the sprint started. Every other number on this board describes the sprint as it stands now — a team that finished 90% of a sprint it doubled halfway through looked identical to one that finished 90% of what it committed to. Now they don't.",
      },
      {
        kind: "improvement",
        text: "Moves made BEFORE a sprint starts are treated as planning, not churn. Grooming the backlog into next sprint is the process working, and counting it would make every well-planned sprint look chaotic while burying the mid-sprint injections that actually cost the team something.",
      },
      {
        kind: "improvement",
        text: "An item that bounces in and out of a sprint counts once, not once per move — “committed” is reconstructed from the interval history rather than guessed, and the panel says so underneath. Where nothing was committed at planning it says “no commitment” rather than reporting 300% delivery.",
      },
    ],
  },
  {
    version: "2.287.6",
    date: "2026-08-13",
    title: "Dates on the organisation overview stop depending on the server",
    highlights: [
      {
        kind: "fix",
        text: "The \"Updated\" date on the organisation overview's project cards was formatted using the server's own locale rather than a fixed one, so the page could be built with different text than your browser expected and fail to load with a \"Something went wrong\" message. It now formats consistently, the same way the projects list was fixed earlier. The \"Expires\" date on API keys and the created date in the classification list are corrected the same way.",
      },
    ],
  },
  {
    version: "2.287.5",
    date: "2026-08-13",
    title: "A Program Increment is shown by its name",
    highlights: [
      {
        kind: "fix",
        text: "When assigning a milestone to a Program Increment, the picker and the Schedule register's PI column showed something like \"PI-7 \u00b7 PI-001\". The \"PI-7\" part was not real: intervals are numbered in one sequence per project that counts sprints too, so a project's first Program Increment is often the seventh interval created. A Program Increment is now shown simply by the name you gave it, and the column sorts the way it reads. An interval with no name still falls back to its sequence number.",
      },
    ],
  },
  {
    version: "2.287.4",
    date: "2026-08-13",
    title: "Throughput no longer claims a team never varies",
    highlights: [
      {
        kind: "fix",
        text: "With a single closed sprint, Throughput reported “±0% variation”. That is arithmetically true — the spread of one number is zero — and it reads as “this team is perfectly predictable”, which is a claim about people that one sprint cannot support. Variation now appears only once three sprints have closed, and until then the panel says so instead. The average is unchanged: finishing 34 items in a sprint is a fact about that sprint and still shows from the first one.",
      },
    ],
  },
  {
    version: "2.287.3",
    date: "2026-08-13",
    title: "Plan a sprint for your own team, not for the whole project",
    highlights: [
      {
        kind: "feature",
        text: "Capacity planning can now be scoped to one team, and opens on the team you lead. A lead sizing their own sprint no longer has to mentally subtract every other squad — the equivalent of putting all of them in the room for each other's planning. Switch to another team, or to All teams, from the picker at the top; projects with no teams are unchanged.",
      },
      {
        kind: "improvement",
        text: "The capacity total now reports the team you are looking at rather than the whole project, so the number a team commits to is that team's number. Capacity recorded for other teams is left untouched when you save.",
      },
    ],
  },
  {
    version: "2.287.2",
    date: "2026-08-13",
    title: "A retro running in front of the team now updates for everyone watching",
    highlights: [
      {
        kind: "fix",
        text: "Notes and action items added during a ceremony never appeared for anyone else — a second person with the board open had to reload to see anything, which is the opposite of what a live retro needs. They now appear as they are added.",
      },
      {
        kind: "fix",
        text: "The same gap silently affected work-item link changes and new organisations, which also never reached other open tabs.",
      },
    ],
  },
  {
    version: "2.287.1",
    date: "2026-08-13",
    title: "Self-hosted updates no longer need a copy of the source repo",
    highlights: [
      {
        kind: "improvement",
        text: "The delivery daemon worked out “what is the newest release?” by reading git tags from a checkout of the source, which only works when the daemon and the instance it updates sit on the same machine. On any other instance it found no tags and reported nothing to update — indistinguishable from being up to date. It now asks the image registry, which is the same place the Updates page already asks and the same place the deploy pulls from.",
      },
      {
        kind: "fix",
        text: "A registry it cannot reach now refuses the pass and says so, rather than reading as “no new version”. An unreachable registry and an up-to-date instance used to look identical in the log.",
      },
    ],
  },
  {
    version: "2.287.0",
    date: "2026-08-13",
    title: "Sprint Health answers the questions a retro actually opens with",
    highlights: [
      {
        kind: "feature",
        text: "Cycle time: once work starts, how long until it is done. Median, 85th percentile and a distribution, so you can say “most things land inside nine days” rather than guessing. It reports how much of your finished work it could actually measure — only items with a recorded start can be timed — and shows no figure at all when nothing can be, instead of a “0 days” that reads as instant delivery.",
      },
      {
        kind: "feature",
        text: "Throughput: how many items you finish per sprint, with the rolling average and how much it varies. The sprint you are in is drawn faded and left out of the average, because a sprint three days old has delivered three days of work and averaging that in makes every team look like it is slowing down. A sprint that finished nothing still gets its bar — closing the gap would quietly redraw the trend as though it never happened.",
      },
      {
        kind: "feature",
        text: "Work type mix: where capacity is going, cut by work item type and by business-versus-enabler. Status and priority say where work stands, neither says what kind of work it is — and a sprint that is 60% defects and one that is 60% features call for opposite conversations.",
      },
      {
        kind: "improvement",
        text: "Every one of these reads the filtered set, so narrowing to a team, an assignee or a label re-answers all of them for that slice. Where a number is built on partial data the panel says so underneath it, including items excluded for finishing before they started.",
      },
    ],
  },
  {
    version: "2.286.6",
    date: "2026-08-13",
    title: "Present mode now actually makes the ceremony readable from a room",
    highlights: [
      {
        kind: "fix",
        text: "Present mode on the ceremony boards went full-screen but changed almost nothing else: only the board title grew. The story-point figure, the completion percentage, the labels and the section tabs all stayed at their desk sizes, which is the one thing a presentation view exists to prevent. Everything now scales together — the headline figures are half again as large.",
      },
    ],
  },
  {
    version: "2.286.5",
    date: "2026-08-13",
    title: "Rolling into the next sprint now starts the one you already planned",
    highlights: [
      {
        kind: "fix",
        text: "Completing a sprint and accepting the offer to start the next one always CREATED a sprint, even when the next one was already planned — so a team who plans ahead ended up with two sprints of the same name, and their real one was left sitting untouched. When the next sprint already exists, that sprint is now started in place; nothing new is created and its dates are left alone.",
      },
      {
        kind: "improvement",
        text: "The roll-over dialog says which of the two it is about to do. For a sprint that already exists it names it — “Start Sprint 2?” — and shows its dates as a record rather than as editable fields, because editing them there was what quietly built a second sprint.",
      },
    ],
  },
  {
    version: "2.286.4",
    date: "2026-08-12",
    title: "Sprint ceremony boards: the retro's follow-through now works end to end",
    highlights: [
      {
        kind: "fix",
        text: "Promoting a retro action into a work item produced a link that went nowhere — a 404. Promote is the control that decides whether a retro changes anything, so the single action a team agreed on was also the one they could not open. Tracked items now link straight to the work item.",
      },
      {
        kind: "fix",
        text: "The Owner picker on action items listed a blank row for every member, and the Owner column showed a dash even for actions that had an owner. Owners now show by name, falling back to their email address.",
      },
      {
        kind: "fix",
        text: "An action item's due date showed the day before the one you picked, for anyone in a time zone behind UTC — enter the 15th, see the 14th.",
      },
      {
        kind: "fix",
        text: "Completing a sprint suggested a name for the next one by counting up, without checking whether it already existed. A team who plans a sprint ahead — which is most of them — ended up with two sprints of the same name. The suggestion now skips names already in use.",
      },
      {
        kind: "improvement",
        text: "The review's Next sprint tab showed a suggested sprint even when the team had already planned the real one, so invented dates were presented in the same voice as fact. It now shows the actual sprint when one exists, and labels a suggestion as “Suggested — not created yet”.",
      },
      {
        kind: "improvement",
        text: "Sprint planning's Capacity panel announced “Within capacity” when no per-member capacity had been recorded at all — reassurance drawn from no data, sitting next to a note saying headroom would read as negative. Capacity now reads “Not set” and headroom stays unknown until you set one.",
      },
    ],
  },
  {
    version: "2.286.3",
    date: "2026-08-12",
    title: "“No active sprint data” while a sprint was plainly running",
    highlights: [
      {
        kind: "fix",
        text: "The burndown on Sprint Health reported no data whenever a project used Program Increments. A PI stays active for as long as any sprint inside it is running, and is numbered above its sprints — so the code asking for “the active interval” got the increment, which holds no work items of its own, and every chart built from it read zero. The same mistake was reporting the increment's name as the current sprint on the portfolio view and on project cards, and was making Cosmo's sprint brief summarise an empty container. All of them now ask for the iteration the team is actually in.",
      },
    ],
  },
  {
    version: "2.286.2",
    date: "2026-08-12",
    title: "Sprint Health can be filtered, and has a real burndown",
    highlights: [
      {
        kind: "feature",
        text: "Sprint Health now has the same filter bar as every other board. Until now every number on it described the whole project, so there was no way to ask “how is my team doing?” or “how are the critical items going?” without leaving the page. The filter applies to every tab, including the charts.",
      },
      {
        kind: "feature",
        text: "A new Burndown tab charts any sprint — not only the one in flight — with remaining work, work completed and an ideal line, in items or story points. It says plainly when it cannot be trusted: if completed work has no recorded completion date it is counted today rather than back-dated, and if most items have no estimate the points view tells you so instead of quietly showing a smaller sprint.",
      },
      {
        kind: "fix",
        text: "The existing burndown widget was measuring the wrong things. It added story points to a count of un-estimated items, producing a total that was neither; it drew the ideal line burning down across weekends, so every team looked behind on a Monday; it compared completion times against a boundary set at the sprint's start time rather than midnight; and an item reopened after being finished stayed counted as delivered. All four are corrected.",
      },
    ],
  },
  {
    version: "2.286.1",
    date: "2026-08-12",
    title: "Sprint ceremony boards open on the right sprint, with the right dates",
    highlights: [
      {
        kind: "fix",
        text: "The Sprint Review / Retro and Sprint Planning boards listed the Program Increment in their sprint picker and opened on it. An increment holds no work of its own, so the board greeted you with a review reading 0 points and 0 of 0 items — which reads as a statement about the team rather than the wrong thing being selected. The picker now lists only sprints, and opens on the one you are in.",
      },
      {
        kind: "fix",
        text: "Sprint and increment dates on the Summary tab read one day early for everyone in a time zone behind UTC — a sprint starting the 28th showed as the 27th. The Next sprint tab had it right, so the same sprint window disagreed with itself across two tabs of one screen.",
      },
      {
        kind: "improvement",
        text: "Both ceremony boards now line up with the rest of the page. Their content sat flush against the sidebar, out of step with every other element, and pressed right up against the board tabs above it, while the header stretched out past the cards below. The section tabs no longer span the full width either, so they read as a set of choices rather than an empty toolbar.",
      },
    ],
  },
  {
    version: "2.286.0",
    date: "2026-08-12",
    title: "Sprint Health can now look across sprints and across a Program Increment",
    highlights: [
      {
        kind: "feature",
        text: "The Sprint Health board has three views. Current sprint is unchanged and still the default. Trend across sprints charts velocity and completion for every finished sprint, with your average and most recent called out. PI rollup totals points, items and sprints for each Program Increment.",
      },
      {
        kind: "improvement",
        text: "Sprints that finished before velocity was being recorded are left out of the charts rather than drawn as zero \u2014 \u201cnot recorded\u201d and \u201cdelivered nothing\u201d are different things. A sprint still in flight is also left out, so a half-finished sprint does not appear next to complete ones as a sudden drop.",
      },
    ],
  },
  {
    version: "2.285.0",
    date: "2026-08-12",
    title: "See what is blocked on the Timeline, and hide what is finished",
    highlights: [
      {
        kind: "feature",
        text: "Two new lenses on the Timeline / Gantt board. Blocked turns impeded work red and draws a line to whatever is holding it up, with everything else faded back, so a large plan answers \u201cwhat is stuck?\u201d at a glance. Hide done drops finished work from the chart so what is still in play has room.",
      },
      {
        kind: "fix",
        text: "Progress shading on Timeline bars always showed zero. The board worked out which statuses count as done from its own columns, and a Timeline board has none \u2014 so nothing ever counted as finished. It now reads the project's workflow, the same place the Status filter takes its options from.",
      },
    ],
  },
  {
    version: "2.284.1",
    date: "2026-08-12",
    title: "The Updates page now confirms an install that worked",
    highlights: [
      {
        kind: "fix",
        text: "After starting an update from the Updates page, the result vanished the moment it succeeded. The outcome and the server log lived inside the “Install this version” panel, and finishing an install means there is nothing left to install — so that panel disappeared and took the confirmation with it, leaving you to infer success from the version number with the log no longer readable. An install that FAILED stayed on screen, so the one result you most want to see was the only one being hidden. The last install and its full log now appear in their own section whether or not another update is waiting.",
      },
    ],
  },
  {
    version: "2.284.0",
    date: "2026-08-12",
    title: "Every board that lists work can now be filtered",
    highlights: [
      {
        kind: "feature",
        text: "The Roadmap, Backlog and Table boards now have the same filter bar as the rest \u2014 search, assignee, type, priority, status, labels, due date and more. With Calendar and RAID last release, every board that lists work items now filters the same way, so narrowing by the same thing gives the same answer wherever you do it.",
      },
      {
        kind: "improvement",
        text: "The Backlog had its own \u201cAssigned to me\u201d button that now duplicated the one in the filter bar; the bar's version does exactly the same thing, so the duplicate is gone. The filter bar also stays on screen when a filter leaves a board empty \u2014 previously it could disappear along with the results, leaving no way to undo the filter.",
      },
    ],
  },
  {
    version: "2.283.3",
    date: "2026-08-12",
    title: "The Next sprint tab on ceremony boards is laid out properly",
    highlights: [
      {
        kind: "improvement",
        text: "The Next sprint tab put a full-width panel holding three short lines above an unframed list, leaving most of the screen empty. It now reads as two columns \u2014 the increment's dates and carry-in on the left, the work rolling into it on the right \u2014 and content no longer stretches across a wide monitor.",
      },
    ],
  },
  {
    version: "2.283.2",
    date: "2026-08-12",
    title: "The Install button on the Updates page now works",
    highlights: [
      {
        kind: "fix",
        text: "Starting an update from the Updates page always failed. One safety check — whether the server has enough free disk for the download and the pre-update backup — cannot be answered from inside the application, so it is handed to the server to answer at the moment it starts. The page understood that, showed the check as “checked on the host”, and offered the button; the request behind the button did not, and treated the handed-off check as a failure. Every install was refused with “Blocked by 1 check(s): Disk headroom”, on the same screen that said all blocking checks had passed. Both sides now read it the same way, and the disk check still runs on the server before anything is downloaded.",
      },
    ],
  },
  {
    version: "2.283.1",
    date: "2026-08-12",
    title: "Filters on the Calendar and RAID boards",
    highlights: [
      {
        kind: "feature",
        text: "The Calendar and RAID boards now have the same filter bar as the other boards \u2014 search, assignee, type, priority, status, labels, due date and the rest. They previously had no filtering at all, so on a busy project the only way to narrow them was to look harder.",
      },
      {
        kind: "improvement",
        text: "All boards that filter now share one definition of what a filter means, so narrowing by the same thing gives the same answer wherever you do it.",
      },
    ],
  },
  {
    version: "2.283.0",
    date: "2026-08-12",
    title: "Milestones belong to a Program Increment; Branches retired",
    highlights: [
      {
        kind: "feature",
        text: "A schedule milestone can now be assigned to a Program Increment, from the Schedule tab of the PM Dashboard or from the milestone\u2019s own panel. The picker offers the Program Increments belonging to that project, so a milestone can be grouped under the increment that actually contains it, and the Schedule register gains a PI column you can sort by. Existing milestones start unassigned \u2014 nothing is guessed on your behalf \u2014 and you can set them as you go.",
      },
      {
        kind: "improvement",
        text: "Branches have been removed. They could only ever be created by seeding \u2014 there was no way to add, rename or delete one in the product \u2014 so the Branch column, filter and picker have gone from the Schedule, Deliverables, Blocked Items and Change Log registers, along with the Deliverable \u201cBranch owner\u201d field. Any branch labels previously recorded against milestones or risks are permanently removed. Exported workbooks keep their column layout, with the Branch cells now blank.",
      },
      {
        kind: "improvement",
        text: "The milestone \u201cPhase\u201d, \u201cMilestone type\u201d and \u201cRelated reference\u201d fields have been retired. They were unused, and dropping them shortens the milestone form. \u201cPhase\u201d is also no longer recognised when importing a spreadsheet; other columns import as before, and an unrecognised column is skipped rather than failing the import.",
      },
    ],
  },
  {
    version: "2.282.1",
    date: "2026-08-12",
    title: "Unfinished work rolls into the next sprint, and the ceremony boards read better",
    highlights: [
      {
        kind: "improvement",
        text: "Completing a sprint now offers to move unfinished work to the NEXT sprint by default, the way you would expect. It previously defaulted to the backlog, so unless you noticed the dropdown, finishing a sprint quietly took the remaining work off every sprint. You can still choose the backlog \u2014 or any planned sprint \u2014 in the dialog.",
      },
      {
        kind: "improvement",
        text: "Present mode on the ceremony boards is now actually readable from across a room; it previously used the same text sizes as the normal view. The Next sprint tab also shows its dates in the same format as the rest of the board instead of raw 2026-08-17 form, and counts read \u201c1 item\u201d rather than \u201c1 items\u201d.",
      },
    ],
  },
  {
    version: "2.282.0",
    date: "2026-08-12",
    title: "Filter by status on the Timeline / Gantt board",
    highlights: [
      {
        kind: "feature",
        text: "The Status filter is now available on the Timeline / Gantt board, under \u201cMore filters\u201d. It was missing because the filter offered only the statuses belonging to the board you were on, and a Timeline board has none of its own \u2014 so the control never appeared. Status belongs to the project's workflow, so the options now come from there and are the same wherever you filter.",
      },
    ],
  },
  {
    version: "2.281.1",
    date: "2026-08-12",
    title: "The Sprint board no longer offers a Milestone filter",
    highlights: [
      {
        kind: "improvement",
        text: "A milestone spans months and cuts across sprints, so on a board already showing a single sprint the Milestone filter almost always matched everything or nothing. It has been removed there \u2014 boards that span sprints, like Kanban and Timeline, still have it. The sprint board also stops loading milestone data it was not going to show.",
      },
    ],
  },
  {
    version: "2.281.0",
    date: "2026-08-11",
    title: "Groundwork for starting an update from the Updates page",
    highlights: [
      {
        kind: "improvement",
        text: "Preparation only \u2014 nothing looks different yet. Cosmos can now record an administrator\u2019s request to install a specific version, with the safety checks applied at the moment the request is made rather than when the page was last loaded, and with a guarantee that two installations can never run at once. The control that uses this arrives with the piece that performs the installation, so that a button never appears before there is something behind it.",
      },
    ],
  },
  {
    version: "2.280.0",
    date: "2026-08-11",
    title: "Safety checks are now run by whichever part of the system can actually see the answer",
    highlights: [
      {
        kind: "improvement",
        text: "One of the pre-update safety checks \u2014 whether there is enough disk space for the new version and the database backup taken before it \u2014 cannot be answered by Cosmos itself, because the application has no visibility of the server\u2019s disk. It was previously shown as an unanswered check that would block any update indefinitely. It is now clearly marked as checked on the server immediately before an update starts, where the answer is actually available, and the update is refused there if the space is not free.",
      },
    ],
  },
  {
    version: "2.279.4",
    date: "2026-08-11",
    title: "Today is your today, not UTC's",
    highlights: [
      {
        kind: "fix",
        text: "Later in the day, anything that defaulted to \u201ctoday\u201d jumped to tomorrow. Time tracking opened on the wrong day and highlighted the wrong column, and a new journal entry or finance record would have been dated a day ahead \u2014 posting into the wrong day. These now read your computer's clock.",
      },
      {
        kind: "improvement",
        text: "Dates that are a whole day rather than a moment \u2014 a due date, a sprint's start and end, the day a time entry belongs to \u2014 deliberately do NOT shift with your time zone, so a sprint that ends on the 20th shows the 20th everywhere. Only genuine timestamps follow your local time.",
      },
    ],
  },
  {
    version: "2.279.3",
    date: "2026-08-11",
    title: "The Type dropdown shows the type you just picked",
    highlights: [
      {
        kind: "fix",
        text: "Changing an item's Type in the side panel updated the type shown next to the ticket number but left the dropdown you had just clicked showing the old one. It now updates immediately \u2014 and if the change fails to save, the dropdown goes back to the type that is actually stored instead of keeping the one that was rejected.",
      },
    ],
  },
  {
    version: "2.279.2",
    date: "2026-08-11",
    title: "Search finds work items by their ticket number",
    highlights: [
      {
        kind: "fix",
        text: "Searching for a ticket number found nothing. Both the search bar and \u2318K matched only the title, even though every result displays the number \u2014 so the one identifier people actually quote to each other was the one thing you could not search for. \u201c3\u201d, \u201cFAL-3\u201d and \u201c#3\u201d now all find the item, and searching by words works exactly as before.",
      },
    ],
  },
  {
    version: "2.279.1",
    date: "2026-08-11",
    title: "Sprints inside a Program Increment can be started again",
    highlights: [
      {
        kind: "fix",
        text: "A sprint could not be started while its own Program Increment was running \u2014 it asked you to finish the previous interval first, and the previous interval WAS the increment the sprint belongs to. Since an increment only finishes when its sprints do, that could never be satisfied. Sprints inside an increment now start normally.",
      },
      {
        kind: "improvement",
        text: "A Program Increment is now treated as what it is: a container for sprints, not an iteration of its own. It starts by itself when its first sprint starts, so there is no Start button on it any more, and it can only be completed once every sprint inside it is finished \u2014 and if any are still open, the message names them.",
      },
      {
        kind: "fix",
        text: "When starting an interval is refused, the screen now shows the real reason instead of a fixed message. Previously every refusal read \u201cAnother interval is already active\u201d, which after this change would often have been wrong.",
      },
    ],
  },
  {
    version: "2.279.0",
    date: "2026-08-11",
    title: "Run sprint planning and sprint review from Cosmos, not a slide deck",
    highlights: [
      {
        kind: "feature",
        text: "Two new board types, Sprint Planning and Sprint Review / Retro, replace the deck most teams rebuild before every ceremony. The numbers are already yours: points delivered, how much of the sprint completed, what shipped ranked heaviest first, what is carrying forward, and the next sprint's dates all come straight from your work items. Nobody retypes them, and they cannot go stale mid-meeting.",
      },
      {
        kind: "feature",
        text: "The retrospective is part of the board. Start / Stop / Continue are ordinary board columns, so you can rename or recolour them — to Went well / Didn't / Try next, or whatever your team uses — without asking for a change. Notes appear for everyone in the room as they are added, and are shown without names by default, because a retro is only honest when nobody has to sign their complaint.",
      },
      {
        kind: "feature",
        text: "Action items can be promoted into real, tracked work in one click, landing on the next sprint with their owner and due date. That is the difference between a decision the team acts on and a list nobody opens again. Press Present for a full-screen view to run the meeting from.",
      },
      {
        kind: "improvement",
        text: "Completing a sprint now records which items rolled into the next one. Previously that was worked out on the fly, so once a sprint closed the list read as empty — a finished sprint could look as though it had carried nothing. Sprints completed before this change say plainly that the list was not recorded, rather than showing a clean slate that never existed.",
      },
    ],
  },
  {
    version: "2.278.2",
    date: "2026-08-11",
    title: "Release notes now load, and registry sign-in details stay with their own registry",
    highlights: [
      {
        kind: "fix",
        text: "The Updates page reported that no release notes had been published even when they had. Notes are now read correctly.",
      },
      {
        kind: "fix",
        text: "Where release notes are hosted somewhere other than your image registry, the sign-in details for the image registry were being sent to that other host as well. They now go only to the registry they belong to. The other host rejected them, but if your installation reads notes from a different registry than it pulls images from, rotating that registry credential is the cautious step.",
      },
    ],
  },
  {
    version: "2.278.1",
    date: "2026-08-11",
    title: "The Updates page now checks the live-collaboration services too",
    highlights: [
      {
        kind: "improvement",
        text: "Plugins that run their own live service \u2014 the whiteboard and PI planning collaboration servers \u2014 ship as separate pieces alongside the main application. The Updates page now confirms those were published for the same release, and refuses to present an update as safe if one is missing. Upgrading without them would leave live collaboration running old code while everything else looked fine.",
      },
    ],
  },
  {
    version: "2.278.0",
    date: "2026-08-11",
    title: "The Updates page now shows what is actually in a new version",
    highlights: [
      {
        kind: "feature",
        text: "When a newer version of Cosmos is available, the Updates page now lists what changed in it \u2014 read straight from the release, without downloading anything. Previously it could tell you a new version existed but not what was in it, which is most of what you need to decide whether to take it.",
      },
      {
        kind: "improvement",
        text: "If notes have not been published for a release, the page says so plainly rather than showing an empty space that could be mistaken for \u201cnothing changed\u201d. When an instance is many versions behind, it also says how many older releases it did not list.",
      },
    ],
  },
  {
    version: "2.277.2",
    date: "2026-08-11",
    title: "The Updates page now tells you when it is still working, or could not finish",
    highlights: [
      {
        kind: "fix",
        text: "The Updates page showed its heading and then an empty space while it was contacting the registry, and stayed empty if that contact failed — so “still checking”, “couldn’t check” and “nothing to report” all looked identical. It now says which of those is happening, and offers a retry when a check fails.",
      },
    ],
  },
  {
    version: "2.277.1",
    date: "2026-08-11",
    title: "Automatic delivery of new versions works again",
    highlights: [
      {
        kind: "fix",
        text: "The service that installs new versions of Cosmos had been looking for them in a location they stopped being published to, so it reported that a release “was not built yet” indefinitely — for versions that had in fact already been built. Because that reads as a normal wait rather than a fault, nothing raised an alarm. It now looks wherever this installation is actually configured to get its images from.",
      },
    ],
  },
  {
    version: "2.277.0",
    date: "2026-08-11",
    title: "See at a glance whether a newer version of Cosmos is available",
    highlights: [
      {
        kind: "feature",
        text: "Administrators get a new Updates page under System administration. It shows the version this installation is running, whether a newer one has been published, and how many releases you are behind — so finding out no longer means asking someone or reading a release feed.",
      },
      {
        kind: "improvement",
        text: "The Updates page also runs a set of safety checks against any newer version it finds, and shows what each one concluded: whether the matching database-migration image was published alongside it, whether the image came from the registry this installation is configured for, and whether the database is reachable. Checks that could not be run are shown as unknown rather than quietly counted as passed.",
      },
      {
        kind: "improvement",
        text: "If the registry cannot be reached, the page says so plainly instead of reporting that you are up to date — not knowing and being current are different answers, and only one of them is safe to act on.",
      },
    ],
  },
  {
    version: "2.276.8",
    date: "2026-08-11",
    title: "Live collaboration keeps working when the realtime service is on its own address",
    highlights: [
      {
        kind: "fix",
        text: "On installations where the live-collaboration service runs on a separate address, the browser silently refused to connect to it. Boards still opened and saved, so nothing looked wrong \u2014 people simply never saw each other's cursors or edits, with no message explaining why. The connection is now permitted for the address each installation is actually configured to use.",
      },
      {
        kind: "fix",
        text: "A whiteboard left open on screen kept re-saving itself even when nobody was drawing, which made boards look as though they had just been edited when they had not. Boards now save when something actually changes.",
      },
    ],
  },
  {
    version: "2.276.7",
    date: "2026-08-11",
    title: "Whiteboards are now part of the build",
    highlights: [
      {
        kind: "feature",
        text: "The Whiteboard — freehand drawing and diagramming boards you can work on alone or together, with a library of ready-made templates — is now included in Cosmos. It stays switched off until an administrator turns it on for your organisation, so nothing changes until you ask for it. Once enabled, Whiteboard appears in the sidebar and boards are private to their creator until explicitly shared.",
      },
    ],
  },
  {
    version: "2.276.6",
    date: "2026-08-11",
    title: "Routine dependency updates",
    highlights: [
      {
        kind: "improvement",
        text: "Ten of the third-party libraries Cosmos is built on were updated to their latest minor and patch releases, including the icon set and the accessibility checker used in testing. Nothing works differently — these are the routine updates that keep the product current with upstream fixes rather than letting them pile up into a risky jump later.",
      },
    ],
  },
  {
    version: "2.276.5",
    date: "2026-08-10",
    title: "The New issue window no longer follows you to another board",
    highlights: [
      {
        kind: "fix",
        text: "If you opened New issue on a board and then switched to a different board of the same kind without closing it, the window stayed on screen — still filling in an issue for the board you had just left, with the page behind it still locked from scrolling. Anything you submitted went to the old board's workflow rather than the one you were looking at. The window now closes when you move to another board or project, so what you see is always the board you are actually on.",
      },
    ],
  },
  {
    version: "2.276.4",
    date: "2026-08-10",
    title: "Database updates apply from a much smaller, faster package",
    highlights: [
      {
        kind: "improvement",
        text: "The component that applies database updates during an upgrade was shipping the entire application build alongside it — roughly 3 GB to run a single command. It now carries only the database tooling it actually uses, about seventeen times smaller. Upgrades transfer far less and start sooner, and there is less software sitting on the machine that touches your database. The update steps themselves are unchanged: all 134 of them were applied to a clean database and checked against their expected result before this shipped.",
      },
    ],
  },
  {
    version: "2.276.3",
    date: "2026-08-10",
    title: "Typefaces now ship with Cosmos instead of being fetched from Google",
    highlights: [
      {
        kind: "improvement",
        text: "The seven typefaces Cosmos uses are now included in the product itself rather than collected from Google while each update is prepared. Nothing looks different — the same fonts render exactly as before. What changes is that preparing an update no longer depends on Google serving the right file at the right moment, which had failed three times in one day and stopped updates from being built at all. Cosmos also no longer needs permission to contact Google's servers, so there is one less outside connection in the product.",
      },
    ],
  },
  {
    version: "2.276.2",
    date: "2026-08-10",
    title: "Updates build more reliably, and the download is smaller",
    highlights: [
      {
        kind: "improvement",
        text: "Preparing a new version used to download a 300 MB graphics-card component that Cosmos never uses, from a third-party site outside our control. When that site was slow or unreachable, the update simply could not be built. It is no longer fetched at all, so releases are quicker, noticeably smaller, and no longer depend on that server being up.",
      },
    ],
  },
  {
    version: "2.276.1",
    date: "2026-08-10",
    title: "The New issue type list now fits the project you are in",
    highlights: [
      {
        kind: "fix",
        text: "Creating an issue used to offer every work item type your organisation has ever defined — so a consulting project listed Permit, Safety Incident, Course and Production Order among dozens of options. The list now shows the types that belong to that project's kind of work, plus the general ones like Task and Risk that apply everywhere. Your own custom types are always shown, and nothing is narrowed when a project has no kind set, so you can never lose access to a type you need.",
      },
    ],
  },
  {
    version: "2.276.0",
    date: "2026-08-07",
    title: "Paid plugins can be unlocked by a signed licence",
    highlights: [
      {
        kind: "feature",
        text: "A plugin can now be marked as needing a licence, and switching it on requires a licence file issued by us — not a setting that anyone with database access could change. Licences are checked entirely on your own hardware: nothing is sent anywhere, and it works identically on a disconnected network. Nothing changes for the plugins you use today, because none of them require a licence yet.",
      },
    ],
  },
  {
    version: "2.275.2",
    date: "2026-08-05",
    title: "An uploaded logo now reaches the documents you export",
    highlights: [
      {
        kind: "fix",
        text: "A logo uploaded in organisation settings appeared everywhere in the app but was quietly missing from every PDF exported from it, with nothing to say it had been dropped. Exported documents now carry it. PNG and JPEG logos are drawn; a WebP or SVG logo still displays in the app but cannot be placed into a document, so those exports are unchanged.",
      },
    ],
  },
  {
    version: "2.275.1",
    date: "2026-08-05",
    title: "Exported documents follow the brand the app is already showing",
    highlights: [
      {
        kind: "fix",
        text: "PDFs exported from a branded deployment came out in plain greyscale unless someone had explicitly re-picked the organisation's look in settings — even though every screen in the app was already showing the brand. Exports now inherit the same brand the app is running, so a document matches the page it came from. Deployments with no brand of their own are unchanged and still export neutral.",
      },
    ],
  },
  {
    version: "2.275.0",
    date: "2026-08-05",
    title: "Project status is a real field, and Finance can show delivery revenue",
    highlights: [
      {
        kind: "feature",
        text: "A project's status was free text, so “Active”, “active” and “in progress” could all sit in the same column and none of them could be filtered or grouped. Status is now a proper field with four values — Draft, Active, On hold and Complete — and existing projects were converted automatically, whatever spelling they were using.",
      },
      {
        kind: "improvement",
        text: "Archiving stays separate from status, so a project can be archived whatever stage it had reached. Previously “archived” competed with the other values and a project could only be one or the other.",
      },
      {
        kind: "feature",
        text: "The Finance page can now carry a revenue panel contributed by an installed add-on, showing fee, time logged, invoiced and paid per project alongside the ledger. It reads the same figures as the schedule, so the two can never disagree.",
      },
    ],
  },
  {
    version: "2.274.0",
    date: "2026-08-05",
    title: "Clients are records now, not text typed onto each project",
    highlights: [
      {
        kind: "feature",
        text: "A project's client was free text, so two spellings of the same firm were two different clients and nothing could be grouped or filtered by them. Clients are now records you pick from: rename one and every project follows, and a former client keeps its history rather than being deleted. Existing projects were matched to clients automatically, ignoring stray spacing and capitalisation.",
      },
      {
        kind: "improvement",
        text: "Projects without a client stay that way \u2014 internal and speculative work does not need one, and choosing a client is never forced before a project can exist.",
      },
    ],
  },
  {
    version: "2.273.0",
    date: "2026-08-05",
    title: "Notes on a project, not just on the things inside it",
    highlights: [
      {
        kind: "feature",
        text: "Risks, changes, blockers, milestones and deliverables could all carry notes and an activity trail; the project itself could not. You can now leave notes against a project directly, and they behave exactly like notes anywhere else \u2014 same history, same permissions.",
      },
    ],
  },
  {
    version: "2.272.0",
    date: "2026-08-05",
    title: "Choose a logo file in Settings",
    highlights: [
      {
        kind: "improvement",
        text: "The upload added in the last release had no way to reach it \u2014 Settings still only offered a URL box. There is now a file picker with a preview of the current logo, and the URL field stays for anyone who would rather point at an image they already host.",
      },
    ],
  },
  {
    version: "2.271.0",
    date: "2026-08-05",
    title: "Upload your organisation's logo instead of hosting it yourself",
    highlights: [
      {
        kind: "improvement",
        text: "Setting an organisation logo meant pasting a URL, which only worked if the image was already hosted somewhere public. You can now upload the file directly \u2014 PNG, JPEG, WebP or SVG, up to 2MB. It is stored alongside your other documents rather than on the web server, so it survives every update; the previous logo is cleaned up when you replace it.",
      },
    ],
  },
  {
    version: "2.270.0",
    date: "2026-08-05",
    title: "Records are no longer marked CUI unless you are a government tenant",
    highlights: [
      {
        kind: "fix",
        text: "Risks, deliverables, blockers and change requests were all being stamped 'CUI' (Controlled Unclassified Information) the moment they were created — in every organisation, including commercial ones that hold no such designation. Nothing in the app ever set that marking deliberately; it was simply the value new records started with, which made it easy to miss and wrong wherever it appeared. Classification is now something only government tenants carry. If that is not you, the field no longer applies and is not shown at all. Existing markings in government organisations are untouched, and any classification anyone deliberately chose is kept.",
      },
      {
        kind: "improvement",
        text: "A deliverable's owner is now a real person from your organisation rather than a typed-in name. That means an owner can be looked up, filtered on, and shown with their avatar, and it opens the door to notifying them. Owners recorded as free text are still readable and are left exactly as they were — nothing was guessed at or reassigned.",
      },
    ],
  },
  {
    version: "2.269.0",
    date: "2026-08-04",
    title: "Two Atelier accent colours corrected to their real values",
    highlights: [
      {
        kind: "fix",
        text: "The Atelier theme carried two accent colours that were stand-ins, picked to sit with the rest of the palette while the real specification wasn't available. Both are now the correct values. Nothing in the app draws on them yet, so no screen looks different today — but anything that uses them from here on will be right.",
      },
      {
        kind: "improvement",
        text: "In dark mode those two colours are lightened so they stay readable against the dark canvas. The specification defines a single value for each with no dark-mode variant, and one of them would have been too faint to read as given.",
      },
    ],
  },
  {
    version: "2.268.0",
    date: "2026-08-04",
    title: "Exported PDFs now look like they came from your organisation",
    highlights: [
      {
        kind: "improvement",
        text: "Contract and audit-log exports were drawn in plain Helvetica and flat greys no matter how your workspace was themed, so a PDF you handed to a client looked unrelated to the product it came out of. They now take their colour and typography from your organisation's theme.",
      },
      {
        kind: "feature",
        text: "An organisation logo you have uploaded is now printed at the top of exported PDFs. A logo you have linked to by web address is not — an export never reaches out to another server to fetch one.",
      },
      {
        kind: "improvement",
        text: "A theme whose text would be unreadable on white paper falls back to the plain look for exports, so a document is never delivered in ink you cannot read.",
      },
    ],
  },
  {
    version: "2.267.0",
    date: "2026-08-04",
    title: "The Atelier skin gets its own typeface, and selection is readable in dark mode",
    highlights: [
      {
        kind: "improvement",
        text: "Atelier — the pearl-and-midnight drafting look — was the only sector theme without a typeface of its own, so it quietly borrowed the default one and leaned on typographic tricks to feel like a drawing office. It now sets its own face, and reads as its own thing rather than a tinted version of everything else.",
      },
      {
        kind: "fix",
        text: "Selecting text in Atelier's dark mode painted dark ink on an undefined highlight, so the selection was effectively invisible. Selected text is now legible in both light and dark.",
      },
      {
        kind: "improvement",
        text: "Atelier carries two further accent colours, so themed artefacts have a fuller palette to draw on.",
      },
    ],
  },
  {
    version: "2.266.1",
    date: "2026-08-03",
    title: "A board assigned to a team is hidden everywhere, not just in the sidebar",
    highlights: [
      {
        kind: "fix",
        text: "Assigning a board to a team removed it from the project's board strip, but the board itself stayed readable to anyone who knew or guessed its address — through the API, a direct link, its columns and dashboard widgets, and by asking Cosmo to list the project's boards. All of those now apply the same rule the sidebar does, and answer \"not found\" rather than revealing that there is a board you are not on the team for.",
      },
      {
        kind: "improvement",
        text: "Project reporting is deliberately unaffected: completion figures still count every board, so two people looking at the same project read the same numbers whatever teams they belong to.",
      },
    ],
  },
  {
    version: "2.266.0",
    date: "2026-08-03",
    title: "Link a planning team to the organisation team it stands for",
    highlights: [
      {
        kind: "feature",
        text: "A PI Planning team can now say which of your organisation's teams it stands for. Edit a team and pick it under \"Stands for\" — objectives and risks raised in planning can then be traced back to the people who actually own the work, instead of living in a second, parallel list of teams.",
      },
      {
        kind: "improvement",
        text: "The picker only offers teams from projects you can open, so it cannot be used to discover the teams on a project restricted to its members. Teams belonging to a different project than the planning team are hidden, with a note saying how many and why.",
      },
    ],
  },
  {
    version: "2.265.5",
    date: "2026-08-02",
    title: "Contracts follow project access, and Cosmo edits what the app allows",
    highlights: [
      {
        kind: "fix",
        text: "Contracts attached to a project restricted to its team were listed to everyone who could read the CRM, along with their terms and value. Contracts now follow the project they belong to; contracts not tied to a project stay visible as before.",
      },
      {
        kind: "fix",
        text: "Asking Cosmo to create or change a KPI needed less permission than doing it in the app, so someone could make changes through the assistant that the screen would have refused. Every agent change now requires exactly what the equivalent screen requires.",
      },
      {
        kind: "improvement",
        text: "The reverse also held: a project manager without organisation-wide rights could edit their own project in the app but not through Cosmo. They can now do both.",
      },
    ],
  },
  {
    version: "2.265.4",
    date: "2026-08-02",
    title: "The meetings list respects project access",
    highlights: [
      {
        kind: "fix",
        text: "Meetings attached to a project restricted to its team were listed to everyone who could read meetings at all — including their notes and transcripts. The list now shows meetings on projects you can open, plus any meeting not tied to a project. This matches what Cosmo was already doing, so the two no longer disagree.",
      },
    ],
  },
  {
    version: "2.265.3",
    date: "2026-08-02",
    title: "Cosmo sees exactly what you see, and nothing more",
    highlights: [
      {
        kind: "fix",
        text: "Projects restricted to their team were restricted only in the app. Asking Cosmo could still surface their risks, blockers, deliverables, changes, objectives, goals, KPIs, milestones, boards, documents, meetings, intervals, tickets and ticket comments — and let you edit or delete them. Every agent tool now checks whether you can open the project, not merely whether it exists.",
      },
      {
        kind: "fix",
        text: "Asking Cosmo about work items searched every ticket in the organisation, including projects you are not on. It now searches only what you can open.",
      },
      {
        kind: "improvement",
        text: "When Cosmo cannot reach something, it now says so without guessing whether it is missing or simply out of your reach, and points you at an owner or admin — rather than insisting it does not exist.",
      },
    ],
  },
  {
    version: "2.265.2",
    date: "2026-08-02",
    title: "Saving works on sites served through a proxy on a custom port",
    highlights: [
      {
        kind: "fix",
        text: "Where the site is reached through a proxy on a port other than the usual one, every attempt to save was turned away as though it had come from a different site — creating, editing and deleting all failed, while merely reading a page looked fine. The check that guards against requests from other sites now takes the port into account, so these sites behave like any other.",
      },
    ],
  },
  {
    version: "2.265.1",
    date: "2026-08-02",
    title: "The assistant follows the same time-reading rules as the app",
    highlights: [
      {
        kind: "fix",
        text: "Asking the assistant about time entries could return everyone's hours — and their pay rates — to anyone who could open the chat, even though the time-tracking screen has shown you only your own since an earlier release. The assistant now applies exactly the same rules: you see the hours you are allowed to see, and rates only for your own entries or with finance access.",
      },
    ],
  },
  {
    version: "2.265.0",
    date: "2026-08-02",
    title: "Timesheets waiting on you, in one place",
    highlights: [
      {
        kind: "feature",
        text: "Time tracking now lists the weeks waiting on your approval, oldest first, with a button that opens each one. Until now the notification announcing a submission was the only way to reach it — read once, and then gone.",
      },
      {
        kind: "improvement",
        text: "The list appears only when something is actually waiting, and counts only the weeks you were asked to approve — not every week you happen to have permission over.",
      },
    ],
  },
  {
    version: "2.264.0",
    date: "2026-08-02",
    title: "See who has asked you to supervise them",
    highlights: [
      {
        kind: "improvement",
        text: "When someone asks you to be their supervisor, Accounting → Payroll now marks their row so you can find it, and marks their name in the supervisor picker so you know you are acting on the right request. Previously the notification was the only record, so once it was dismissed there was nothing to go back to.",
      },
    ],
  },
  {
    version: "2.263.1",
    date: "2026-08-02",
    title: "Pay rates stay behind finance permissions in exports too",
    highlights: [
      {
        kind: "fix",
        text: "The project workbook mirrored to SharePoint included a Cost Rate column for every staffed person, whatever the permissions of whoever triggered it — even though the staffing screen deliberately hides that column from the same people. Exports now follow the same rule as the screen: rates appear only for those with finance access.",
      },
    ],
  },
  {
    version: "2.263.0",
    date: "2026-08-02",
    title: "A timesheet needs a supervisor before it can be submitted",
    highlights: [
      {
        kind: "feature",
        text: "Submitting a week now requires a supervisor. Before this, a week from someone nobody supervised was accepted, routed to nobody in particular, and sat unapproved with no one aware of it.",
      },
      {
        kind: "feature",
        text: "If you have no supervisor, the Submit button opens a request instead of failing: choose one or more people who can approve time and they are notified. They still make the assignment — you cannot appoint your own approver.",
      },
      {
        kind: "improvement",
        text: "The time-tracking page now says plainly whether you can submit, and tells apart \"nobody supervises you\" (which you can fix by asking) from \"nobody in the organisation can approve time yet\" (which needs an owner or admin to grant the Reviewer / Approver role).",
      },
      {
        kind: "improvement",
        text: "Nobody is locked out by the new rule: it does not apply if you can approve your own time, if you have no employee record, or if your organisation has nobody who could supervise you.",
      },
    ],
  },
  {
    version: "2.262.1",
    date: "2026-08-02",
    title: "Notifications open the week they are about",
    highlights: [
      {
        kind: "fix",
        text: "Opening a notification about someone's submitted timesheet took you to the wrong week — a week earlier, with no hours in it — for anyone in a timezone behind UTC. The link now opens the week it refers to.",
      },
    ],
  },
  {
    version: "2.262.0",
    date: "2026-08-02",
    title: "Pages you cannot see are now pages you cannot open",
    highlights: [
      {
        kind: "fix",
        text: "Typing the address of a screen your role hides — Payroll, Finance, Banking, Tax, Invoices — used to open it anyway. No figures were ever exposed, because the data is checked separately, but the page itself should never have loaded. Those screens now show a clear \"no access\" message.",
      },
      {
        kind: "improvement",
        text: "Whether you may open a page is now decided by the same rule that decides whether it appears in your sidebar, so the two can no longer disagree.",
      },
      {
        kind: "fix",
        text: "Choosing supervisors opened a panel that was cut off by the employees table and pushed underneath it. It is now a proper dialog, with room for full names.",
      },
      {
        kind: "improvement",
        text: "Pay runs explain themselves: what a run actually does, what posting one means, and why to preview it first.",
      },
      {
        kind: "fix",
        text: "The supervisor picker told you nobody in the organisation could approve time, even right after you had granted somebody the Reviewer / Approver role. The real obstacle was that they had no employee record — it now names the person and says to add them.",
      },
      {
        kind: "feature",
        text: "Right-click any day in the week grid to edit or remove the hours on it, or to log more. Removing an entry previously existed only in List view, so fixing a day you had logged wrongly meant switching views to do it — the grid is where you spot the mistake, so it is now where you can fix it. Where a day holds several entries, each is named by its hours and description so you can tell them apart.",
      },
    ],
  },
  {
    version: "2.261.0",
    date: "2026-08-01",
    title: "Accounting pages now live at accounting addresses",
    highlights: [
      {
        kind: "improvement",
        text: "The Accounting menu served pages whose web address started with /finance, so the address bar and the breadcrumb trail disagreed with the menu you clicked. Finance, Banking, Payroll, Tax and Invoices now all sit under .../accounting/..., matching what the trail says. Existing links and bookmarks to the old addresses still work — they forward to the new ones.",
      },
      {
        kind: "improvement",
        text: "Invoices moved out of CRM and into Accounting, where people were already looking for it.",
      },
      {
        kind: "improvement",
        text: "The separate Accounting page is gone; its Reports, Journal and Chart of Accounts are now tabs on the Finance page. One less menu item to choose between, and the breadcrumb no longer reads \"Accounting › Accounting\".",
      },
    ],
  },
  {
    version: "2.260.1",
    date: "2026-08-01",
    title: "Point people at the right screen",
    highlights: [
      {
        kind: "fix",
        text: "The prompt shown to someone with no supervisor told them to ask for one under \"Finance → Payroll\". Payroll lives under Accounting, so the one actionable instruction in that message pointed at a menu that does not exist.",
      },
    ],
  },
  {
    version: "2.260.0",
    date: "2026-08-01",
    title: "You can open the timesheet you were asked to approve",
    highlights: [
      {
        kind: "fix",
        text: "If a week was sent to you for approval but you are not that person's supervisor, you were notified and then met an empty page — and the notification linked straight to it. You can now open and act on any timesheet routed to you.",
      },
      {
        kind: "improvement",
        text: "That visibility is limited to weeks still waiting on your decision. Once you approve or return one it lapses — being asked to approve somebody's week does not become standing access to their time.",
      },
    ],
  },
  {
    version: "2.259.0",
    date: "2026-08-01",
    title: "Put your whole team on payroll in one click",
    highlights: [
      {
        kind: "feature",
        text: "Accounting → Payroll now tells you how many people have no employee record and offers to create them all at once. Until now they had to be added one at a time, so organisations sat with a full member list and no employee records — which meant nobody could be given a supervisor and no timesheet had anywhere to go for approval.",
      },
      {
        kind: "improvement",
        text: "Everyone missing a record is pre-selected, and you can untick anyone who should not be on payroll — contractors, or people who do not book time. Running it again is safe: anyone who already has a record is left exactly as they are.",
      },
      {
        kind: "improvement",
        text: "ACTION NEEDED: new records are created with a cost rate of $0.00. No rate is ever guessed, because an invented one would quietly mis-state labor cost and contract burn. Set the real rates in the Employees table before your next pay run, or that time will be costed at zero.",
      },
    ],
  },
  {
    version: "2.258.0",
    date: "2026-08-01",
    title: "Managing a project no longer means approving everyone's time",
    highlights: [
      {
        kind: "improvement",
        text: "The Project Manager role no longer approves time. Running a project and signing off company hours are separate authorities — approved hours go to payroll, to a contract line and sometimes to an invoice — and bundling them meant that giving someone a project quietly made them an approver for the whole organisation. Project managers still see time; they no longer sign it off.",
      },
      {
        kind: "improvement",
        text: "Time approval now sits with whoever supervises the person, with organisation owners and admins, or with the Reviewer / Approver role — which exists so you can grant approval authority without also handing someone a project. ACTION NEEDED: nobody is given that role automatically, so assign it to the people who should be approving.",
      },
    ],
  },
  {
    version: "2.257.0",
    date: "2026-08-01",
    title: "Removing time now asks why — and says what really happens",
    highlights: [
      {
        kind: "feature",
        text: "Removing a time entry now asks you to confirm and to say why, with the common reasons — wrong day, duplicate, wrong project — as one-click choices. Until now it removed the entry the instant you clicked, and recorded no explanation at all.",
      },
      {
        kind: "improvement",
        text: "The action is called \"Remove\" rather than \"Delete\", and the dialog says plainly that the entry is kept in the record with your name, the time and your reason. It was never actually deleted — the wording just implied it was.",
      },
      {
        kind: "improvement",
        text: "A reason is now required by the system itself, not merely by the screen, so hours can never be removed without an explanation attached.",
      },
    ],
  },
  {
    version: "2.256.0",
    date: "2026-08-01",
    title: "More than one supervisor, and only people who can actually approve",
    highlights: [
      {
        kind: "feature",
        text: "An employee can now have several supervisors — a deputy covering leave, or a second lead on another programme. Every one of them is notified when a week is submitted, so a single approver being away no longer stalls a timesheet.",
      },
      {
        kind: "improvement",
        text: "Only people who can actually approve time are offered when you add a supervisor. Anyone already assigned stays listed even if they lack that permission, marked as such, so an existing arrangement is never silently lost — but new ones have to be someone the organisation has trusted with approvals.",
      },
      {
        kind: "improvement",
        text: "Supervisors are still set by someone with permission to manage people or payroll — never by the person being supervised — and every change is written to the audit log. Whoever is named is notified that they now approve that person's time.",
      },
      {
        kind: "improvement",
        text: "If you have no supervisor, the time-tracking page now says so plainly and tells you to ask your supervisor to add you, rather than letting you submit a week that reaches nobody.",
      },
      {
        kind: "fix",
        text: "Setting a supervisor no longer requires finance access. An HR or people admin can now run the org chart without also being able to see pay rates.",
      },
    ],
  },
  {
    version: "2.255.0",
    date: "2026-08-01",
    title: "Submitted timesheets now go to someone",
    highlights: [
      {
        kind: "feature",
        text: "Submitting a week now tells you who it went to. If your employee record names a supervisor it goes to them; otherwise it goes to everyone in your organisation who can approve time.",
      },
      {
        kind: "feature",
        text: "Approvers are notified the moment a timesheet is submitted, and you are notified when yours is approved or returned — with the reason it came back. Opening the notification takes you straight to that week.",
      },
      {
        kind: "feature",
        text: "The Submit button now says who the week is about to go to before you press it, and warns you plainly when nobody is set up to approve your time — so hours are never handed in to nobody.",
      },
      {
        kind: "improvement",
        text: "A submitted week shows who it is waiting on, not just that it was submitted. Everyone it was routed to is recorded on the timesheet as of the moment you submitted, so later changes to the org chart never rewrite who a past week was handed to.",
      },
      {
        kind: "fix",
        text: "An employee record listing itself as its own supervisor made that person's timesheet impossible to approve — they were barred from approving their own week, and nobody else was designated. Such a record is now correctly read as having no supervisor.",
      },
    ],
  },
  {
    version: "2.254.0",
    date: "2026-08-01",
    title: "One way to approve time, and an export that agrees with payroll",
    highlights: [
      {
        kind: "improvement",
        text: "Approving time now happens in exactly one place — a person's week, through the timesheet. A separate bulk endpoint could approve any set of entries directly, skipping the week's workflow and the check that you are actually the approver for those people. It had no users and has been removed.",
      },
      {
        kind: "fix",
        text: "The PM template export priced labour differently from payroll and contract burn, so the same hours produced a different figure depending on where you read it. All three now use the same calculation.",
      },
    ],
  },
  {
    version: "2.253.2",
    date: "2026-08-01",
    title: "Filter a board by estimate",
    highlights: [
      {
        kind: "feature",
        text: "Boards can be filtered by time estimate — under 4h, 4–8h, 1–3 days, over 3 days, or not yet estimated. The bands are working days rather than round numbers, and the control only appears when something on the board is estimated.",
      },
    ],
  },
  {
    version: "2.253.1",
    date: "2026-08-01",
    title: "Contract burn and payroll agree on the same hours",
    highlights: [
      {
        kind: "fix",
        text: "Contract burn — how much of a CLIN's funded value has been consumed — was calculated differently from payroll, so the same hours at the same rates produced two different figures. On 400 entries they differed by 22 cents, and the gap widened as entries accumulated. Both now price labour the same way, rounded to the cent per line as an invoice or a pay run does.",
      },
      {
        kind: "fix",
        text: "A time entry with no rate and no employee cost rate no longer makes a CLIN's burn unreadable; it counts as zero.",
      },
    ],
  },
  {
    version: "2.253.0",
    date: "2026-08-01",
    title: "Take back a timesheet you submitted by mistake",
    highlights: [
      {
        kind: "feature",
        text: "Submitted the wrong week, or spotted a missing entry straight after? A \"Withdraw\" button now sits next to a submitted week's status, and puts it back in your hands. Previously the only way out was asking your supervisor to return it, which recorded a rejection nobody had actually made.",
      },
      {
        kind: "improvement",
        text: "Withdrawing is not a rejection: no reason is recorded, the week simply goes back to Open, and resubmitting is clean. Once a supervisor has approved it the button is gone — at that point returning it is theirs to do.",
      },
    ],
  },
  {
    version: "2.252.3",
    date: "2026-07-31",
    title: "An issue's right-click menu says where it takes you",
    highlights: [
      {
        kind: "fix",
        text: "“Open in board” on an issue sounded like it would open the board that issue sits on, but it opens your default board for that project — an issue lives in a column, so it can appear on several boards at once. The entry now reads “Open project board”. To share a specific issue, use Copy link, which addresses the issue itself.",
      },
    ],
  },
  {
    version: "2.252.2",
    date: "2026-08-01",
    title: "Filter a board by milestone, blockers and points",
    highlights: [
      {
        kind: "feature",
        text: "Boards can now be filtered by milestone, by whether work is blocked, and by story points — including an explicit \"No estimate\" option for unestimated work. Points and milestones list only what's actually on the board.",
      },
    ],
  },
  {
    version: "2.252.1",
    date: "2026-07-31",
    title: "Breadcrumbs spell board names properly",
    highlights: [
      {
        kind: "fix",
        text: "The breadcrumb above a board wrote acronyms as ordinary words — “Okr View” next to a tab reading “OKR View”, and the same for the RAID Log, RFI Tracker, BOM Table, SLA Dashboard, Attendee CRM and seven others. Each now reads exactly as the board is named.",
      },
    ],
  },
  {
    version: "2.252.0",
    date: "2026-08-01",
    title: "Submit your week, and have it approved",
    highlights: [
      {
        kind: "feature",
        text: "Time is now submitted a week at a time, not an entry at a time. \"Submit week\" sits in the week header, and the week's status — Open, Submitted, Approved or Returned — is shown alongside it.",
      },
      {
        kind: "feature",
        text: "Supervisors can approve or return a report's week from the same screen: pick the person, review the week, then Approve or Return. Returning requires a reason, and that reason is shown to them on the week that came back.",
      },
      {
        kind: "improvement",
        text: "You cannot approve your own timesheet when you have a supervisor — that is theirs to do. If you have no supervisor, you can, because otherwise your hours could never be approved at all.",
      },
      {
        kind: "improvement",
        text: "Approving a week never revives entries you had removed from it, and a returned week clears its earlier approval rather than carrying a stale signature.",
      },
    ],
  },
  {
    version: "2.251.5",
    date: "2026-07-31",
    title: "Issue and schedule dates read the same everywhere",
    highlights: [
      {
        kind: "fix",
        text: "Comment and attachment dates on an issue, the updates feed, and the deliverable and schedule trackers are now written identically by the server and by your browser, so they can no longer disagree and pop a “Something went wrong” error.",
      },
    ],
  },
  {
    version: "2.251.4",
    date: "2026-07-31",
    title: "Board dates no longer risk an error on load",
    highlights: [
      {
        kind: "fix",
        text: "Sprint dates, backlog interval ranges, the table view's due dates and the dashboard activity feed are now written the same way by the server and by your browser. Previously the two could disagree and pop a “Something went wrong” error when a board first loaded.",
      },
    ],
  },
  {
    version: "2.251.3",
    date: "2026-08-01",
    title: "More ways to slice a board",
    highlights: [
      {
        kind: "feature",
        text: "Boards can now be filtered by status, work category, reporter and due date, alongside the existing lenses. Due date offers what you'd actually ask a board — overdue, due this week, due this month, or no date — rather than a calendar picker.",
      },
    ],
  },
  {
    version: "2.251.2",
    date: "2026-07-31",
    title: "Timesheet dates read the same everywhere",
    highlights: [
      {
        kind: "fix",
        text: "The date on a time entry is now formatted the same way everywhere it appears, so the list and the week grid can never show an entry on different days, and the column no longer risks the “Something went wrong” error that comes from the page and the server disagreeing about a date.",
      },
    ],
  },
  {
    version: "2.251.1",
    date: "2026-08-01",
    title: "A removed time entry stays removed",
    highlights: [
      {
        kind: "fix",
        text: "A time entry you had removed could still be submitted for approval, approved, and counted toward a contract's consumed budget — putting deleted hours back into billing without anyone seeing it happen. Removed entries are now excluded everywhere: approvals, pay runs, contract burn, the finance summary, exports, and anything the assistant reports about hours.",
      },
    ],
  },
  {
    version: "2.251.0",
    date: "2026-08-01",
    title: "Time entries keep their history",
    highlights: [
      {
        kind: "feature",
        text: "Deleting a time entry no longer erases it. The entry disappears from your timesheet exactly as before, but the record is kept — who removed it, when, and optionally why. A timekeeping record that can be silently deleted cannot be used to answer an audit, or to settle a billing dispute.",
      },
      {
        kind: "feature",
        text: "Every edit to a time entry is now recorded with the actual values — what it said before, what it says now, and who changed it. Previously the log only noted that \"hours changed\", which cannot answer \"changed from what?\".",
      },
      {
        kind: "improvement",
        text: "Hours are now grouped into pay periods, which is what approval, payroll and invoicing all work in. Existing entries were filed into the week they were already logged against; nothing moved.",
      },
    ],
  },
  {
    version: "2.250.5",
    date: "2026-08-01",
    title: "The Project Manager role fits its name",
    highlights: [
      {
        kind: "improvement",
        text: "The built-in Project Manager role no longer grants authority over every project in the organisation. It lets you create projects and fully run the ones you manage — settings, boards, sprints, milestones and the rest — while projects you're merely a member of behave like any other member's. Owners and admins are unchanged, and everyone keeps the ticket editing they already had.",
      },
    ],
  },
  {
    version: "2.250.4",
    date: "2026-07-31",
    title: "A calmer board filter bar",
    highlights: [
      {
        kind: "improvement",
        text: "The board filter bar now leads with what you reach for most — assignee, type, priority, label — and tucks the rest behind \"More filters\". Anything you've actually set stays visible: if a tucked-away filter is narrowing the board, the row opens itself and the button shows how many are active, so a filtered board never looks broken.",
      },
    ],
  },
  {
    version: "2.250.3",
    date: "2026-07-31",
    title: "No more “Something went wrong” on the projects list",
    highlights: [
      {
        kind: "fix",
        text: "Opening Projects could pop a “Something went wrong” error, caused by the “Updated” and due dates on project cards being formatted differently by the server and your browser. Those dates now read the same from both, so the error is gone.",
      },
    ],
  },
  {
    version: "2.250.2",
    date: "2026-07-31",
    title: "Filter a board by label",
    highlights: [
      {
        kind: "feature",
        text: "Boards now have a Label filter, on the Kanban and Sprint boards and the Timeline. Picking several labels widens the view — an item shows if it carries any of them. The menu lists only labels actually on the board, and hides itself when there are none.",
      },
    ],
  },
  {
    version: "2.250.1",
    date: "2026-07-31",
    title: "Time entries show the day they were logged",
    highlights: [
      {
        kind: "fix",
        text: "The time-tracking list showed every entry one day earlier than it was logged for anyone in a timezone behind UTC — so the same entry appeared on two different days depending on whether you looked at the list or the week grid. The list was the one that was wrong. Because the day decides which week and which pay period an entry belongs to, this affected more than appearances.",
      },
    ],
  },
  {
    version: "2.250.0",
    date: "2026-07-31",
    title: "Supervisors can see their team's time",
    highlights: [
      {
        kind: "feature",
        text: "Employees can now be given a supervisor, set on the employee record under Accounting → Payroll. A supervisor can then review a report's hours week by week from the time-tracking page, without being handed access to the whole organisation.",
      },
      {
        kind: "feature",
        text: "Time tracking has a \"whose time\" picker for anyone who can see more than their own. Your own time is always the default, and a colleague's week is read-only — you cannot log or edit hours on someone else's behalf.",
      },
      {
        kind: "fix",
        text: "Day and week totals now describe one person. Anyone able to see other people's entries — org admins, until now — had those hours silently added into their own weekly total.",
      },
      {
        kind: "improvement",
        text: "Supervisors see hours, not money. Rates on someone else's entry still require finance access, so confirming that a week was worked never reveals what anyone is paid.",
      },
      {
        kind: "improvement",
        text: "The supervisor picker will not offer anyone who already reports up through that person, so the org chart cannot be tangled into a loop.",
      },
    ],
  },
  {
    version: "2.249.22",
    date: "2026-07-31",
    title: "Your time entries are yours",
    highlights: [
      {
        kind: "fix",
        text: "The time-tracking list returned every entry in the organisation — including the rate on each one — to anyone who could open the page. Members and view-only users now see their own entries and nobody else's. Supervisors, finance and admins are unaffected.",
      },
      {
        kind: "fix",
        text: "Rates on other people's entries are now shown only with finance access. Your own rate is always visible to you.",
      },
      {
        kind: "improvement",
        text: "Filtering time by project now respects team-scoped project access, so the time list can no longer surface work on a project you cannot otherwise see.",
      },
    ],
  },
  {
    version: "2.249.21",
    date: "2026-07-31",
    title: "See a project's work by team",
    highlights: [
      {
        kind: "feature",
        text: "Boards can now be grouped into swimlanes by team, and a Team filter shows one team's tasking or all of it. Available on the Kanban and Sprint boards, and the Team filter on the Timeline/Gantt. The control only appears on projects that actually have teams.",
      },
      {
        kind: "improvement",
        text: "A team's work means the work assigned to its members, so it reflects your existing data with nothing to set up. Unassigned work sits under \"No team\", and someone on two teams has their items counted under both when filtering.",
      },
    ],
  },
  {
    version: "2.249.20",
    date: "2026-07-31",
    title: "A project's manager can actually run it",
    highlights: [
      {
        kind: "improvement",
        text: "Someone set as a Manager on a project can now manage it end to end — settings, boards, the PM dashboard, sprints, milestones, risks, deliverables, KPIs and the rest — without needing an org-wide admin role. Around 44 actions previously required org-level permission an ordinary member doesn't have.",
      },
      {
        kind: "fix",
        text: "A project-management permission granted through a job-function role no longer confers authority over every project in the org. It now applies where you are a manager of that project; org owners and admins are unchanged. Deleting a project remains with owners and admins.",
      },
    ],
  },
  {
    version: "2.249.19",
    date: "2026-07-31",
    title: "Project cards show the project's managers",
    highlights: [
      {
        kind: "fix",
        text: "A project card showed a single person under a \"Lead\" label, chosen in a way that could change on its own when more than one person qualified — and it preferred the Lead role, so a project's actual managers were hidden. Cards now show the project's managers, all of them, in a stable order.",
      },
    ],
  },
  {
    version: "2.249.18",
    date: "2026-07-31",
    title: "Limited-visibility projects are properly hidden",
    highlights: [
      {
        kind: "fix",
        text: "When a project's visibility is limited to its members, someone holding a Project Manager role no longer sees it across the org — that role is meant for running a project, not for reaching every project. Owners and org admins still see everything, as before.",
      },
      {
        kind: "fix",
        text: "Project counts now match what you can actually open. A hidden project was still included in the totals in the header and on the dashboard, so the number disagreed with the list beneath it.",
      },
    ],
  },
  {
    version: "2.249.17",
    date: "2026-07-31",
    title: "The milestone date field tells you when it isn't yours to set",
    highlights: [
      {
        kind: "fix",
        text: "When a milestone follows its linked work, its due date comes from that work — so typing a date into the edit dialog was saved and then immediately replaced, with nothing explaining why. The field is now read-only in that case and says what it follows. Turning Auto status off hands it straight back, no save required.",
      },
    ],
  },
  {
    version: "2.249.16",
    date: "2026-07-31",
    title: "A board can belong to a team",
    highlights: [
      {
        kind: "feature",
        text: "A project's boards can now be assigned to a team, so a board only appears for that team's members. Boards with no team stay shared with the whole project — which is every board today, so nothing changes until you assign one. Project managers and admins continue to see all of them.",
      },
    ],
  },
  {
    version: "2.249.15",
    date: "2026-07-31",
    title: "Project roles below Manager now mean something",
    highlights: [
      {
        kind: "improvement",
        text: "The Members picker has always offered Manager, Lead, Member and Viewer, but only Manager changed anything — someone set to Viewer could still edit. Viewer is now genuinely read-only within that project, and Lead can manage the project's boards without needing an org-wide grant. Member is unchanged, and nobody loses access they had.",
      },
    ],
  },
  {
    version: "2.249.14",
    date: "2026-07-31",
    title: "A milestone's date follows the work it tracks",
    highlights: [
      {
        kind: "fix",
        text: "A milestone created from a ticket kept whatever date it started with, even after you changed that ticket's planned end date — so the Milestones board and the issue disagreed. The milestone's date now follows its linked work, using the latest planned end where several items are linked. Milestones you manage by hand, and ones with no linked work, are unchanged.",
      },
    ],
  },
  {
    version: "2.249.13",
    date: "2026-07-31",
    title: "A project limited to its members is now hidden everywhere",
    highlights: [
      {
        kind: "fix",
        text: "A project limited to its members was hidden from the projects list and its own pages, but its work items still appeared in the org-wide Issues list, its filters and the activity feed — and its name could still be found through @-mention search or by asking the assistant to list projects. All of those now respect the limit. Org admins and the owner keep access, as before, and organisations with no limited projects are unaffected.",
      },
    ],
  },
  {
    version: "2.249.12",
    date: "2026-07-30",
    title: "One Milestone type in the Issues filter, not two",
    highlights: [
      {
        kind: "fix",
        text: "The Issues page offered “Milestone” twice in its Type filter, and one of them matched nothing — two different milestone types were being seeded under the same name. The unused one is gone, so there is a single Milestone to filter by. Nothing you have filed changes: the duplicate is only removed where no work item was using it.",
      },
    ],
  },
  {
    version: "2.249.11",
    date: "2026-07-30",
    title: "Copy link gives you the issue, and labels are editable after filing",
    highlights: [
      {
        kind: "fix",
        text: "“Copy link” on an issue copied a link to the project, not the issue — so pasting it left the reader on the board with no idea which ticket you meant. It now copies a link that opens that issue's details.",
      },
      {
        kind: "improvement",
        text: "Labels can be added, changed and removed from an issue's details. They could be set when the issue was created and never touched again, because the details panel had no label control at all.",
      },
    ],
  },
  {
    version: "2.249.10",
    date: "2026-07-30",
    title: "Member-only projects hold on three more screens",
    highlights: [
      {
        kind: "fix",
        text: "When a project is limited to its own members, three screens still answered for anyone in the organisation who held the matching permission — the project's own work-item list, and a key result's linked tickets and check-ins. They now apply the same members-only rule as everywhere else. No project is affected unless it has that limit switched on.",
      },
    ],
  },
  {
    version: "2.249.9",
    date: "2026-07-30",
    title: "Milestones stay in step across every screen that shows them",
    highlights: [
      {
        kind: "fix",
        text: "A milestone added, renamed, re-dated or deleted on the Milestones board did not update the PM Dashboard's Schedule until you reloaded — and a change made on Schedule did not reach the Milestones board or the Release Timeline. They are the same milestones, and every screen now updates as soon as any of them changes.",
      },
    ],
  },
  {
    version: "2.249.8",
    date: "2026-07-30",
    title: "Create and staff teams from a project's Members page",
    highlights: [
      {
        kind: "feature",
        text: "A project's Members page now has a Teams section: create a team, add people from the project onto it, mark a lead, and remove or delete as things change. Only a project manager or org admin can edit them; everyone else sees the teams read-only.",
      },
    ],
  },
  {
    version: "2.249.7",
    date: "2026-07-30",
    title: "Limiting a project to its members now actually hides it",
    highlights: [
      {
        kind: "fix",
        text: "Turning on “Limit to project members” hid the project from lists and blocked its data, but someone who navigated straight to the project could still open it and see its boards, milestones, risks and the rest. Every page of a limited project is now hidden from people who are not members. Org admins and the owner still keep access, as before.",
      },
    ],
  },
  {
    version: "2.249.6",
    date: "2026-07-30",
    title: "A limited project stays out of the analytics rollup too",
    highlights: [
      {
        kind: "fix",
        text: "A project limited to its members still appeared in the portfolio analytics rollup — its name, key and progress were visible to anyone who could read analytics, even though they could not open it. It is now excluded for people who cannot see the project. Organisations with no limited projects are unaffected.",
      },
    ],
  },
  {
    version: "2.249.5",
    date: "2026-07-30",
    title: "Dependency refresh, and no more “Invalid Date” in chart tooltips",
    highlights: [
      {
        kind: "fix",
        text: "Hovering a point on the analytics or KPI charts could show “Invalid Date” in the tooltip when a data point had no date. Those tooltips now leave the label blank instead.",
      },
      {
        kind: "improvement",
        text: "Routine update of 50 libraries to their latest compatible versions.",
      },
    ],
  },
  {
    version: "2.249.4",
    date: "2026-07-30",
    title: "Teams, and a switch to limit a project to its members",
    highlights: [
      {
        kind: "feature",
        text: "A project can now have teams, managed by its manager or an org admin, and Project Settings gains a Visibility switch. Turn it on and only the project's members can see it — plus org admins and the owner, who always keep access so a project cannot be locked away from the people who administer it. Use it for work a subcontractor or partner team should not see.",
      },
      {
        kind: "improvement",
        text: "Every project stays visible to the whole organisation until someone turns that switch on, so nothing changes for existing projects.",
      },
    ],
  },
  {
    version: "2.249.3",
    date: "2026-07-30",
    title: "Choose which boards your project shows by default",
    highlights: [
      {
        kind: "feature",
        text: "Project Settings has a new Default Boards section listing every board in the project with a switch. Turn one off — a Bug Tracker nobody needs, say — and it stops appearing in the board strip for the whole team. The board and everything in it are untouched, and anyone can bring it back for themselves from the strip's overflow menu.",
      },
    ],
  },
  {
    version: "2.249.2",
    date: "2026-07-30",
    title: "Intervals read top to bottom, and PIs fold away",
    highlights: [
      {
        kind: "fix",
        text: "The Intervals page listed everything newest-first, so Sprint 5 sat above Sprint 1 and a Program Increment's sprints read backwards. Intervals now run in order down the page, inside a PI as well as outside one.",
      },
      {
        kind: "feature",
        text: "A Program Increment can now be collapsed to tuck its sprints out of the way, and expanded again. PIs start expanded, so nothing disappears until you choose to fold it.",
      },
    ],
  },
  {
    version: "2.249.1",
    date: "2026-07-30",
    title: "Adding someone to a project tells you the truth",
    highlights: [
      {
        kind: "fix",
        text: "Adding a member to a project reported “Member added to project.” even when the request had failed — alongside the error, with the form cleared and no new member in the list. It now only confirms when the person was actually added, and keeps your selection if something goes wrong so you can retry.",
      },
      {
        kind: "improvement",
        text: "The top-level Team tab is now called Org, since it lists everyone in the organisation. Teams are a project-level concept now, and one word could not keep meaning both.",
      },
    ],
  },
  {
    version: "2.249.0",
    date: "2026-07-30",
    title: "See objectives delivered by Features, not just numbers",
    highlights: [
      {
        kind: "feature",
        text: "An objective can now be linked to the work items that deliver it, so a stakeholder reading a PI Objective can see the Features behind it rather than only a key-result number. Use “Link work items” on an objective’s menu on the OKR View board. The objective then shows how much of that delivery is done — “2/3 delivered” — next to its progress.",
      },
      {
        kind: "improvement",
        text: "An objective with no key results used to sit at 0% forever, whatever was happening underneath. It now reports the share of its linked delivery that is complete. Objectives that already have key results are unaffected: those still set the percentage, so no number you are reading today changes.",
      },
      {
        kind: "improvement",
        text: "Key-result and objective link pickers now offer Features first instead of listing every ticket in creation order. Project Settings → Delivery mapping changes that to any type you prefer, separately for key results and objectives. Nothing is hidden: every other type stays linkable, and links you already have are untouched.",
      },
    ],
  },
  {
    version: "2.248.2",
    date: "2026-07-30",
    title: "A project limited to its members is hidden everywhere, not just when opened",
    highlights: [
      {
        kind: "fix",
        text: "When a project is limited to its own members, that limit now holds across every one of its screens — boards, milestones, risks, deliverables, intervals, analytics — and the project no longer appears in the projects list or on the dashboard for people who cannot open it. Projects that are not limited behave exactly as before.",
      },
    ],
  },
  {
    version: "2.248.1",
    date: "2026-07-30",
    title: "Sprint planning asks the right people for capacity",
    highlights: [
      {
        kind: "fix",
        text: "Starting a sprint listed everyone in the organisation for capacity planning, including automated agents like Foreman — which were being asked for an allocation of points or hours they cannot have. Capacity now lists the people on that project only, and never bots.",
      },
      {
        kind: "improvement",
        text: "Projects can now have teams, and a project can be set so that only its members see it. Existing projects are unchanged: every project stays visible exactly as it is today until someone turns this on.",
      },
    ],
  },
  {
    version: "2.248.0",
    date: "2026-07-30",
    title: "Create objectives on Goals / Objectives, not just the OKR board",
    highlights: [
      {
        kind: "feature",
        text: "You can add an objective straight from the Goals / Objectives board — title, interval and committed-or-stretch — instead of having to go to the OKR View board for it. That board is optional, so on a project without it there was previously no way to create an objective at all, even though the section describing them was right there.",
      },
      {
        kind: "improvement",
        text: "The two boards now stay in step. They show the same objectives, and an objective created on either one appears on the other immediately rather than after a reload.",
      },
    ],
  },
  {
    version: "2.247.5",
    date: "2026-07-30",
    title: "Each line of effort listed once when you log PM work",
    highlights: [
      {
        kind: "fix",
        text: "The Branch picker repeated the LOE number — “LOE1 LOE 1 — Authorize, Cloud & Data” — in the New Change Request, New Blocker, New Deliverable and New Schedule Item dialogs. It read correctly when editing an existing row, so only the dialog that creates the record was affected. Every line of effort is now named once, everywhere.",
      },
    ],
  },
  {
    version: "2.247.4",
    date: "2026-07-30",
    title: "Clearer empty state on Goals / Objectives",
    highlights: [
      {
        kind: "fix",
        text: "The Objectives section named the wrong board when a project had none, and ran two words together. It now points at the OKR View board by name.",
      },
    ],
  },
  {
    version: "2.247.3",
    date: "2026-07-30",
    title: "You can actually set an objective's interval and commitment now",
    highlights: [
      {
        kind: "fix",
        text: "PI Objectives shipped without a way to create one. An objective could be tied to an interval and marked committed or uncommitted in the data, but no screen offered either field — so the feature was unreachable. The OKRs board now has an interval picker and an “Uncommitted (stretch)” checkbox, on both the create row and the edit dialog.",
      },
      {
        kind: "fix",
        text: "The Objectives section on the Goals / Objectives board rendered nothing at all when a project had no objectives, so there was no sign the feature existed and no hint where objectives are created. It now says so, and points at the OKRs board.",
      },
    ],
  },
  {
    version: "2.247.2",
    date: "2026-07-29",
    title: "A comment box that starts small, and activity that names the sprint",
    highlights: [
      {
        kind: "improvement",
        text: "The comment box on a ticket opened as a 300-pixel-tall empty rectangle — it was borrowing its shape from the full-page note editor. It now rests at about two lines, grows as you write, and scrolls in place once it is tall enough, so a one-line reply no longer leaves a crater in the detail panel and a long one is still comfortable to write. Editing a posted comment behaves the same way, and so does the comment box in the PM dashboard's side panel.",
      },
      {
        kind: "fix",
        text: "Activity for a sprint change read “changed interval to Unknown” instead of naming the sprint you moved the item into. The Activity page now names the sprint — and the status lane, the person and the work-item type — behind every change. A ticket's own Activity tab had the same gap for type changes and is fixed too.",
      },
      {
        kind: "improvement",
        text: "When a change points at something since deleted, activity no longer invents a value: it says what changed and leaves the value out rather than claiming “Unknown”. The home dashboard's Recent activity widget also stopped showing raw database column names like “intervalId”.",
      },
    ],
  },
  {
    version: "2.247.1",
    date: "2026-07-29",
    title: "Ticket links open again, and a tidier risk register",
    highlights: [
      {
        kind: "fix",
        text: "Clicking a link to a ticket — from the Activity feed, a mention, or a shared URL — dropped you on the Issues list instead of opening the ticket. It now opens. If the ticket has since been deleted, or isn't one you have access to, you get told so rather than being left wondering.",
      },
      {
        kind: "improvement",
        text: "The risk register no longer asks for a Branch. It wasn't doing anything useful on a risk, and the picker was showing each LOE's number twice — \"LOE1 LOE 1 — …\". The other PM registers that still use Branch now show it once.",
      },
      {
        kind: "improvement",
        text: "A risk's Owner is now picked from your members instead of typed in by hand, so risks can't end up assigned to a misspelling.",
      },
    ],
  },
  {
    version: "2.247.0",
    date: "2026-07-29",
    title: "PI Objectives and sprint goals, next to your project goals",
    highlights: [
      {
        kind: "feature",
        text: "An objective can now belong to an interval — a Program Increment or a sprint — and be marked committed or uncommitted. Uncommitted is SAFe's stretch objective: planned for, deliberately not promised, and not counted toward what the PI is accountable for.",
      },
      {
        kind: "feature",
        text: "The Goals board is now Goals / Objectives, and lists those objectives grouped under the interval they belong to, with a count of what's committed to each. A sprint's own goal appears at the head of its group — until now it was only visible inside that sprint's settings.",
      },
      {
        kind: "improvement",
        text: "Deleting a Program Increment leaves its objectives in place, simply untimeboxed, rather than deleting them along with it — the same way deleting a PI already leaves its sprints alone.",
      },
    ],
  },
  {
    version: "2.246.3",
    date: "2026-07-29",
    title: "One Milestone, not two, in Client Engagement projects",
    highlights: [
      {
        kind: "fix",
        text: "Client Engagement projects offered two different “Milestone” types in the New issue dialog. Only one of them was ever a real milestone — the other created an ordinary work item that never reached the Milestones board, the Release Timeline or the Gantt. The duplicate is no longer offered. Anything already filed as one keeps its type and stays exactly where it is, and can now be retyped.",
      },
    ],
  },
  {
    version: "2.246.2",
    date: "2026-07-29",
    title: "Every project template now switches on the features it promises",
    highlights: [
      {
        kind: "fix",
        text: "Projects started from the Construction, Client Engagement, Course, Event, Production Run and Operations templates had no Intervals button, even though each of those templates defines its own kind of interval — Phases, Modules, Days, Runs and Releases. Intervals are now switched on for all of them, on existing projects as well as new ones.",
      },
      {
        kind: "fix",
        text: "Those same templates listed Risks, Decisions and Meeting Notes as enabled features, none of which were real settings — so they quietly did nothing. Construction, Client Engagement, Production Run and Operations projects now get a working Risk Register on the PM Dashboard instead. If you had already changed a project's features yourself, your choices are left exactly as you set them.",
      },
      {
        kind: "improvement",
        text: "The template editor under Settings offered the same three features that did nothing, and hid the ones that work. It now lists every feature a project can actually turn on, including the Roadmap, Files and the full PM Dashboard suite.",
      },
    ],
  },
  {
    version: "2.246.1",
    date: "2026-07-29",
    title: "Project boards now honour access policies",
    highlights: [
      {
        kind: "fix",
        text: "If your organisation used an access policy to keep someone out of a project's work, the org-wide Issues list respected it but the project's own board did not — the items were still readable by opening the project directly. The board now applies the same policy as everywhere else. Organisations with no such policies see no change.",
      },
    ],
  },
  {
    version: "2.246.0",
    date: "2026-07-29",
    title: "One “New issue” form, on every board",
    highlights: [
      {
        kind: "improvement",
        text: "Which details you could fill in when creating an issue depended on where you happened to be standing: the Table, Backlog, Timeline, Calendar and RAID boards offered a cut-down form with no description, story points, labels or custom fields, and the Kanban's per-column “Add card” could only set a title. Every board now opens the same full New issue form the Issues page uses.",
      },
      {
        kind: "feature",
        text: "That form now has a Status picker, so you choose where a new issue lands instead of it silently going to the first column of the project's first board. On a board it offers that board's own statuses; on Timeline, Calendar and RAID — which have no workflow of their own — it offers the project's.",
      },
      {
        kind: "improvement",
        text: "The per-column “Add card” buttons are gone from the Kanban and Scrum boards; “New issue” in the toolbar above replaces them. New RAID entries still arrive pre-categorised, now as an editable label.",
      },
      {
        kind: "feature",
        text: "Right-clicking an issue on the Issues page now offers the changes you actually make most often — assign it to someone, set its status, move it into a sprint or PI, or change its priority — each as a submenu with a tick against its current value. Statuses and sprints are the ones belonging to that issue's own project.",
      },
    ],
  },
  {
    version: "2.245.0",
    date: "2026-07-29",
    title: "Plan into any sprint, and move between them from the board",
    highlights: [
      {
        kind: "fix",
        text: "On the Backlog, a sprint only appeared once something was already in it — so a sprint you had just created had nowhere to drop onto, and there was no way to drag work into it. Every sprint you can still plan into now has its own section, empty or not. Finished sprints stay listed only while they still hold work, so the list keeps to what you're actually planning.",
      },
      {
        kind: "improvement",
        text: "The sprint buttons along the top of a Scrum board now switch the board to that sprint, instead of opening a panel that just described it. There's an “All items” button to come back out to everything, and the sprint summary above — dates, goal, progress, and the velocity and carry-over of a finished sprint — follows whichever one you're looking at.",
      },
    ],
  },
  {
    version: "2.244.2",
    date: "2026-07-29",
    title: "Milestones filed as work items now reach the Milestones board",
    highlights: [
      {
        kind: "fix",
        text: "Anything created as a “Milestone” from a board's New issue dialog became a work item, so it never showed on the Milestones board, the Release Timeline or the PM dashboard. Those now have real milestones, dated and ordered as you filed them, and the original ticket stays put — with its comments and history — linked to the milestone it created.",
      },
      {
        kind: "improvement",
        text: "Because the ticket stays linked, the milestone tracks it: move the ticket to Done and the milestone reads as complete. A “Milestone” item with no due date is left alone rather than given an invented date — add a due date and it can be converted.",
      },
    ],
  },
  {
    version: "2.244.1",
    date: "2026-07-29",
    title: "Timeline: pick your work items straight off the chart",
    highlights: [
      {
        kind: "fix",
        text: "The gear beside the Critical path button opens its settings again. Clicking it used to drop the whole board into an error screen, which made choosing what counts as critical impossible to reach.",
      },
      {
        kind: "feature",
        text: "Click a bar in the chart to select that work item, so you can aim the Shift buttons without hunting for its row. Ctrl/Cmd-click adds or removes one, and Shift-click takes everything in between. Double-click or right-click a bar to open the ticket, and dragging still reschedules exactly as before.",
      },
      {
        kind: "improvement",
        text: "Shift-click the work-item checkboxes to select a whole range at once, instead of ticking every row one at a time. It picks up from the last row you clicked and only ever covers rows you can actually see.",
      },
      {
        kind: "improvement",
        text: "The work-items checkboxes now sit in their own column and stay out of the way until you hover a row or start selecting, so the list reads as tickets first.",
      },
    ],
  },
  {
    version: "2.244.0",
    date: "2026-07-29",
    title: "A Timeline / Gantt you can actually drive",
    highlights: [
      {
        kind: "feature",
        text: "Zoom in and out of the timeline — buttons, a percentage that resets to 100% when clicked, and Ctrl/Cmd + scroll over the chart. The work-items column text scales with it. Ordinary scrolling still scrolls.",
      },
      {
        kind: "feature",
        text: "A fullscreen view showing just the work items and the calendar, with everything else out of the way. Escape leaves it.",
      },
      {
        kind: "feature",
        text: "You choose what the Critical Path means. The gear beside the button offers the chain with the most dependencies, the longest duration, the latest finish, or the most overdue and blocked work — and can dim everything off the path so it stands out.",
      },
      {
        kind: "improvement",
        text: "Shift now moves only the work items you tick, instead of every item on the board at once. With nothing selected the Shift buttons stay disabled rather than quietly moving everything.",
      },
      {
        kind: "improvement",
        text: "Removed the Compress and Expand buttons. They looked like view controls but rewrote every visible item's dates, so “see a wider window” and “move everyone's plan” were the same click. Zoom replaces them without touching your schedule.",
      },
    ],
  },
  {
    version: "2.243.3",
    date: "2026-07-29",
    title: "Fixes for creating and classifying work",
    highlights: [
      {
        kind: "fix",
        text: "On the Timeline / Gantt, Calendar, RAID Log and Roadmap boards, the “New issue” dialog opened with Status empty and “Create issue” greyed out, so nothing could be created from them. Those boards define no statuses of their own; the dialog now offers the project's statuses.",
      },
      {
        kind: "improvement",
        text: "“Milestone”, “Goal”, “KPI”, “Objective”, “Key Result” and “Risk” are no longer offered as issue types when creating work. Each of those is a real thing in its own right with its own board, and an issue filed as one never appeared there — a “milestone” created this way never reached the Milestones board. Existing items are untouched and still editable.",
      },
      {
        kind: "fix",
        text: "The Type column on the Issues page showed an icon's internal name next to the type — “CheckSquare Task”, “Layers Feature”. It now shows the icon.",
      },
    ],
  },
  {
    version: "2.243.2",
    date: "2026-07-28",
    title: "Milestones show up on the Timeline / Gantt",
    highlights: [
      {
        kind: "fix",
        text: "Milestones did not appear on the Timeline / Gantt, and the diamonds it did show were ordinary work items that happened to start and finish on the same day. The Gantt now shows your real milestones — the same ones on the Milestones board — and clicking one opens it there, so it is edited in a single place.",
      },
      {
        kind: "improvement",
        text: "A project now has one kind of milestone. The Roadmap could previously hold its own separate “milestone” entries, which never had a date and never appeared on any schedule; those have been retired so a milestone means the same thing on every board.",
      },
    ],
  },
  {
    version: "2.243.1",
    date: "2026-07-28",
    title: "Restores the Intervals button on affected software projects",
    highlights: [
      {
        kind: "fix",
        text: "Software projects created before the template was corrected had no Intervals button in the project header, and the last fix only reached projects using an older internal setting — so some were left without it. Those projects now get the full set of features the template was meant to give them, including Intervals. A project whose features were changed by hand is left exactly as configured.",
      },
    ],
  },
  {
    version: "2.243.0",
    date: "2026-07-28",
    title: "Labels you can actually manage",
    highlights: [
      {
        kind: "feature",
        text: "Labels are now managed in one place. “Manage labels” on the Issues page lists every label in your organization with how many work items use it, and lets you rename, merge or delete one across every project at once — none of which was possible when a label was just text typed onto a ticket.",
      },
      {
        kind: "improvement",
        text: "“Security”, “security” and “SECURITY” were three separate entries in every label filter. They are now one label, and existing tickets were converted automatically — the spelling your organization used most is the one kept.",
      },
      {
        kind: "improvement",
        text: "Renaming a label onto one that already exists merges them, and tells you how many items moved.",
      },
    ],
  },
  {
    version: "2.242.0",
    date: "2026-07-28",
    title: "Edit a ticket from wherever you found it",
    highlights: [
      {
        kind: "feature",
        text: "The Issues page now opens the same full editor the boards use. Previously a ticket opened there was read-only, so making any change meant finding it again on a board — you can now edit it where you found it.",
      },
      {
        kind: "feature",
        text: "Tickets on the Table, Calendar and RAID boards are now clickable and open that same editor. On the Calendar and RAID boards they had been display-only.",
      },
      {
        kind: "feature",
        text: "A ticket's type can be changed after it is created — a Story that turns out to be a Bug, or a Task that grows into a Feature, no longer has to be recreated.",
      },
      {
        kind: "fix",
        text: "A wide table or code block in a description used to drag the whole ticket panel sideways, pushing the fields out of view. Wide content now scrolls on its own.",
      },
    ],
  },
  {
    version: "2.241.1",
    date: "2026-07-28",
    title: "Fixes losing your work when editing a ticket",
    highlights: [
      {
        kind: "fix",
        text: "Typing a ticket description and then changing any other field on it — status, assignee, priority, sprint — discarded what you had typed and put the previously saved text back. Your in-progress edits are now kept.",
      },
      {
        kind: "fix",
        text: "Projects created before the last release still showed a board named “Sprint Dashboard”. Those are renamed to “Sprint Health”; a board you renamed yourself is left alone.",
      },
    ],
  },
  {
    version: "2.241.0",
    date: "2026-07-28",
    title: "New software projects get the current template",
    highlights: [
      {
        kind: "fix",
        text: "A new Software Project was still being created from an older template — a board called “Sprint Dashboard” instead of “Sprint Health”, and no Intervals button in the project header. New projects now get the current set of boards and features.",
      },
      {
        kind: "fix",
        text: "Fixed a case where changing any project feature could permanently remove the Intervals button from projects created before that feature was renamed.",
      },
    ],
  },
  {
    version: "2.240.3",
    date: "2026-07-27",
    title: "Add-on updates now reach organizations already using them",
    highlights: [
      {
        kind: "fix",
        text: "When an add-on shipped new setup — the eight new PI Planning roles, for instance — organizations that already had it enabled kept the old set until an admin happened to toggle it in Settings. Those updates now apply on their own, so the new roles appear where they were expected.",
      },
    ],
  },
  {
    version: "2.240.2",
    date: "2026-07-27",
    title: "Restores the build, delivering the PI Planning improvements",
    highlights: [
      {
        kind: "fix",
        text: "The last two releases failed to build, so the PI Planning role and editing improvements never reached instances. Nothing was lost — each release stopped before deploying anything. This fixes the build and delivers them.",
      },
    ],
  },
  {
    version: "2.240.1",
    date: "2026-07-27",
    title: "Fixes a build failure that blocked the previous release",
    highlights: [
      {
        kind: "fix",
        text: "The 2.240.0 image failed to build, so the PI Planning role and editing improvements never reached instances. Nothing was lost — the release simply stopped before deploying. This restores the build.",
      },
    ],
  },
  {
    version: "2.240.0",
    date: "2026-07-27",
    title: "PI Planning: roles for the whole team, and nothing you can't edit",
    highlights: [
      {
        kind: "feature",
        text: "Eight more SAFe roles — Developer, Tester/QA, Business Analyst, UX Designer, DevOps/System Team, Agile Coach, Epic Owner and Solution Train Engineer. The previous six covered leadership only, which left most of the people actually in the room with no role to hold. Organizations already using PI Planning get the new roles automatically.",
      },
      {
        kind: "improvement",
        text: "Anything you create during an event can now be corrected. Cards can be renamed and annotated, risks can be re-titled and re-scored after they're raised, and a confidence vote opened by mistake can be relabelled or discarded. Re-scoring a risk recalculates its level, and leaves your Resolved/Owned/Accepted/Mitigated decision alone.",
      },
    ],
  },
  {
    version: "2.239.0",
    date: "2026-07-27",
    title: "PI Planning: run the event to a clock, and break out by team",
    highlights: [
      {
        kind: "feature",
        text: "Planning events now have an agenda and a timer. Load the standard SAFe two-day running order in one click or build your own, then start, pause and complete each segment — everyone in the event sees the same countdown, and overrunning is shown rather than enforced.",
      },
      {
        kind: "feature",
        text: "A team breakout view shows one team's plan on its own: their features by iteration, their objectives and predictability, their risks, and what still stands in the way of committing — without the rest of the train competing for the screen.",
      },
      {
        kind: "feature",
        text: "Export an event for people who don't use Cosmos: a Markdown summary of the whole plan, or the objectives, risks and board as spreadsheets.",
      },
      {
        kind: "feature",
        text: "Start a new PI from the last one. It carries over the setup you'd otherwise retype — the same teams, projects, iteration columns and agenda — and none of the previous PI's features, objectives or risks, which belong to that PI's record.",
      },
    ],
  },
  {
    version: "2.238.0",
    date: "2026-07-27",
    title: "PI Planning: see who's in the room, and right-click anything",
    highlights: [
      {
        kind: "feature",
        text: "A planning event now shows everyone currently in it, which section they're on, and what they have open — so you can tell at a glance whether the teams have arrived, and whether someone else is already editing the objective you were about to change.",
      },
      {
        kind: "feature",
        text: "Right-click any card, objective, risk, team or event for the actions it supports. On the program board this includes moving a feature to another iteration or team by name, which drag-and-drop can't do once the board is wide enough to scroll — and can't do at all from a keyboard.",
      },
      {
        kind: "feature",
        text: "New to PI Planning? \"Load reference event\" builds a complete worked example — a filled program board, objectives with business value, ROAM'd risks and a closed confidence vote — clearly badged as sample data and removable in one click.",
      },
    ],
  },
  {
    version: "2.237.5",
    date: "2026-07-27",
    title: "PI Planning: the confidence vote now works on existing instances",
    highlights: [
      {
        kind: "fix",
        text: "Running a confidence vote in PI Planning failed on organizations that enabled the add-on before the feature shipped, because part of its storage was never created for them. Existing events, objectives and risks are unaffected — nothing was lost, and the vote now opens, collects and closes normally.",
      },
    ],
  },
  {
    version: "2.237.4",
    date: "2026-07-27",
    title: "Turning on an add-on now takes you straight to it",
    highlights: [
      {
        kind: "fix",
        text: "Enabling an add-on under Settings → Plugins now adds it to your sidebar immediately. Previously the switch flipped but the link only appeared after a full page reload, which made it look as though the add-on had failed to install.",
      },
    ],
  },
  {
    version: "2.237.3",
    date: "2026-07-27",
    title: "Releases now reach your instance automatically",
    highlights: [
      {
        kind: "fix",
        text: "Updates published to Cosmos now roll out to your instance on their own. Previously a release could be built and then quietly never installed, leaving you on an older version with nothing to indicate anything had gone wrong.",
      },
    ],
  },
  {
    version: "2.237.2",
    date: "2026-07-26",
    title: "Plugins: add-ons can now ship their own libraries",
    highlights: [
      {
        kind: "improvement",
        text: "Optional capability bundles under Settings → Plugins can now bring the software libraries they need with them, so richer add-ons — collaborative, realtime surfaces among them — can be offered to your organization. Nothing changes for plugins you have already enabled.",
      },
    ],
  },
  {
    version: "2.237.1",
    date: "2026-07-25",
    title: "Accessibility: copy-token button now announced to screen readers",
    highlights: [
      {
        kind: "fix",
        text: "The copy button next to a newly created API key now has an accessible name, so screen readers announce it as “Copy API token” (and “Copied” after you copy) instead of just “button”.",
      },
    ],
  },
  {
    version: "2.237.0",
    date: "2026-07-24",
    title: "Plugins: opt-in capability bundles per organization",
    highlights: [
      {
        kind: "feature",
        text: "New Settings → Plugins tab: organization admins can enable, disable, and configure optional capability bundles for their org. Plugins are off until you turn them on, and disabling one hides its surfaces while keeping its data so re-enabling restores everything.",
      },
    ],
  },
  {
    version: "2.236.0",
    date: "2026-07-24",
    title: "Comments: rich mention input (name chips, not raw tokens)",
    highlights: [
      {
        kind: "improvement",
        text: "The comment box (new and edit) is now a rich editor like Notes — @-mention someone and you see their name as a chip while composing, instead of a raw <@…> token. Posting is unchanged; existing comments still render correctly.",
      },
    ],
  },
  {
    version: "2.235.2",
    date: "2026-07-24",
    title: "Fix: names (not UUIDs) in Table group headers",
    highlights: [
      {
        kind: "fix",
        text: "Grouping the Table view by Assignee (or Type, Status, Interval) now shows the person's name, the type/status name, etc. in the group headers — previously the raw UUID/key was shown. Empty groups read “Unassigned”/“No type”.",
      },
    ],
  },
  {
    version: "2.235.1",
    date: "2026-07-24",
    title: "New Board: discipline tabs for the sector presets",
    highlights: [
      {
        kind: "improvement",
        text: "The New Board gallery now has category tabs for each discipline — Construction, Consulting, Education, Events, Manufacturing, Operations — so the sector presets are browsable by field instead of crowding the Tracking tab. The functional tabs (Agile, Planning, Analytics, …) keep the generic board types.",
      },
    ],
  },
  {
    version: "2.235.0",
    date: "2026-07-24",
    title: "Every board preset available in New Board",
    highlights: [
      {
        kind: "feature",
        text: "The New Board gallery now offers all the preset boards from every project type — RFI Tracker, Submittal Log, Deliverable Tracker, Vendor Tracker, Work-Order Kanban, Incident Board, Grading Board, and more (32 in all) — not just your project type's. They slot into the existing category tabs, so any team can adopt another discipline's board when it's useful. Kanban presets bring their column setup.",
      },
    ],
  },
  {
    version: "2.234.0",
    date: "2026-07-24",
    title: "Intervals: consistent label, project-type default kind",
    highlights: [
      {
        kind: "improvement",
        text: "The project header entry now reads “Intervals” for every project type, instead of a per-type label. The project's sector still drives the DEFAULT kind pre-selected when you create one (Sprint for software, Phase for construction/consulting, Module for education, Run for manufacturing, Release for ops, Event Day for events) — and every kind remains available in the picker.",
      },
    ],
  },
  {
    version: "2.233.2",
    date: "2026-07-24",
    title: "Filter bar shows only the custom-field filters in use",
    highlights: [
      {
        kind: "improvement",
        text: "The Timeline and Kanban filter bar now shows a custom-field filter (e.g. Repro steps, Release version, Environment, Severity) only when items on that board actually use it — so bug-specific fields no longer clutter a board full of stories and tasks. An active filter stays visible so you can always clear it.",
      },
    ],
  },
  {
    version: "2.233.1",
    date: "2026-07-24",
    title: "Fix: Sprints nav link + wider Manage-sprints drawer",
    highlights: [
      {
        kind: "fix",
        text: "Restored the top-level Sprints link in the project header — the cycle→interval rename accidentally changed an internal feature-flag key, hiding it. The internal key is a stored identifier and stays as-is; only the user-facing wording changed.",
      },
      {
        kind: "fix",
        text: "The Manage-sprints drawer on the Sprint Board now opens to a comfortable width instead of a narrow strip.",
      },
    ],
  },
  {
    version: "2.233.0",
    date: "2026-07-24",
    title: "“Cycles” are now “Intervals”",
    highlights: [
      {
        kind: "improvement",
        text: "Renamed the generic time-boxed container from “cycle” to “interval” across the whole app. An interval is the umbrella term for a Sprint, Phase, Program Increment, Release, and the other kinds — the old “cycle” wording implied it was one specific kind. Your data and sprints are unchanged; it's the same feature with clearer, kind-neutral naming (per-sector labels like “Sprints” still apply where a project uses them).",
      },
    ],
  },
  {
    version: "2.232.0",
    date: "2026-07-23",
    title: "Roll straight into the next sprint on completion",
    highlights: [
      {
        kind: "feature",
        text: "When you complete a sprint, you're now offered a pre-filled next sprint — same duration, incremented name, inheriting the same Program Increment — so you can start the following sprint in one click. Edit the details or skip it entirely.",
      },
    ],
  },
  {
    version: "2.231.0",
    date: "2026-07-23",
    title: "Sprints: cleaner navigation + manage-in-context",
    highlights: [
      {
        kind: "improvement",
        text: "Sprints moved off the crowded board tab strip. There's now a top-level Sprints link in the project header, and a Manage button on the Sprint Board opens a drawer with the full sprint lifecycle (create/start/complete) so you can run sprints without leaving the board.",
      },
      {
        kind: "improvement",
        text: "Renamed the “Sprint Dashboard” board to “Sprint Health” — it's a health/metrics view (workload, burn rate, status), not a management surface.",
      },
      {
        kind: "fix",
        text: "Sprint date ranges in the Sprint Board detail popup now show the exact calendar days entered (previously a day early in western timezones).",
      },
    ],
  },
  {
    version: "2.230.2",
    date: "2026-07-23",
    title: "Type filter now lists only the types on the board",
    highlights: [
      {
        kind: "improvement",
        text: "The Type filter on the Timeline and Kanban boards now shows only the work-item types actually present on that board, instead of the org's entire type catalog — so a software project no longer sees construction/manufacturing/event types it never uses. (The Table view already worked this way.) An active type selection stays visible so you can always clear it.",
      },
    ],
  },
  {
    version: "2.230.1",
    date: "2026-07-23",
    title: "Sprint planning polish: correct card dates, member emails, empty-sprint pacing",
    highlights: [
      {
        kind: "fix",
        text: "Sprint/cycle cards showed dates one day early in western timezones — the start/end dates now render as the exact calendar days you entered.",
      },
      {
        kind: "improvement",
        text: "The start-sprint capacity list now shows each member's email under their name, so two people with the same display name are no longer indistinguishable.",
      },
      {
        kind: "fix",
        text: "The sprint-review Pacing tile now reads “—” for a sprint with no items, instead of a misleading “On track / 1× ideal.”",
      },
    ],
  },
  {
    version: "2.230.0",
    date: "2026-07-23",
    title: "Sprint planning: capacity-aware start + sprint review",
    highlights: [
      {
        kind: "feature",
        text: "Starting a sprint now opens a planning dialog first: set each member's capacity and availability, a sprint goal, and see committed scope vs. team capacity live with an over-commitment warning — instead of the sprint jumping straight to active.",
      },
      {
        kind: "feature",
        text: "Completing a sprint now runs a review step — efficiency, burn rate, pacing against the ideal burndown, and items/points completed — before the finalize/rehome step.",
      },
      {
        kind: "improvement",
        text: "A planned sprint can be edited or deleted freely before it starts, with regression tests locking the behavior in.",
      },
    ],
  },
  {
    version: "2.229.0",
    date: "2026-07-23",
    title: "Gantt: Dependencies view keeps epic/feature/story nesting",
    highlights: [
      {
        kind: "improvement",
        text: "Turning on the Dependencies lens on the timeline now keeps the same epic → feature → story nesting as the normal view, instead of flattening every linked item into a single list. Parents in the chain are shown for structure, and collapse works the same as when the lens is off.",
      },
    ],
  },
  {
    version: "2.228.0",
    date: "2026-07-23",
    title: "Cosmo: date awareness, day-safe dates, larger action budget",
    highlights: [
      {
        kind: "fix",
        text: "Cosmo now knows the current date and time (US Eastern), so 'due tomorrow', 'by Friday', and 'end of the sprint' resolve to the right calendar date instead of a guessed one.",
      },
      {
        kind: "fix",
        text: "Fixed the off-by-one where a date you asked for (e.g. July 24) was saved as the day before — due dates, start dates, and sprint windows are now stored as whole calendar days and show the same day in every timezone.",
      },
      {
        kind: "feature",
        text: "Cosmo can set a due date and start date at creation time (not just afterward), so 'create these stories due tomorrow' lands the dates in one step.",
      },
      {
        kind: "feature",
        text: "Raised Cosmo's per-message action budget so it can carry out org- and project-wide bulk actions without stopping early; if it does hit the limit it now tells you exactly how many actions it applied and offers to continue.",
      },
      {
        kind: "improvement",
        text: "Cosmo asks before proceeding when a request is ambiguous rather than guessing or half-finishing — and when new items fall inside a sprint's dates it offers to add them to that sprint.",
      },
    ],
  },
  {
    version: "2.227.0",
    date: "2026-07-23",
    title: "Gantt: actuals shown by default, new Plan drift lens",
    highlights: [
      {
        kind: "feature",
        text: "The timeline now shows each item at its actual dates by default — solid bars colored by schedule health (green on/ahead, red slipped, amber started-late). No toggle needed to see reality.",
      },
      {
        kind: "feature",
        text: "The old Actuals toggle is now Plan drift: turn it on to overlay the original planned dates as a faded ghost behind each actual bar, so you can see exactly how the schedule moved.",
      },
      {
        kind: "improvement",
        text: "Items that have already started or finished reschedule from their detail panel rather than by dragging the bar, keeping recorded actuals stable; not-yet-started items still drag on the Gantt as before.",
      },
    ],
  },
  {
    version: "2.226.0",
    date: "2026-07-23",
    title: "Gantt: resizable Work Items column + status-dropdown fix",
    highlights: [
      {
        kind: "feature",
        text: "The Work Items column on the timeline is now resizable — drag the handle on its right edge to show more or less of the name column; the width is remembered.",
      },
      {
        kind: "fix",
        text: "Fixed the status dropdown not opening when you open an item’s detail from a Gantt bar — a tap on a bar no longer holds the pointer, so the detail panel’s controls receive their clicks.",
      },
    ],
  },
  {
    version: "2.225.1",
    date: "2026-07-23",
    title: "Dependencies view: show every linked item; arrows on the actual bars",
    highlights: [
      {
        kind: "fix",
        text: "The Dependencies lens now shows EVERY linked item (built off the full item list, so a linked collapsed child no longer disappears) and refetches links when toggled so items you just linked appear without a hard refresh. Dependency arrows now connect the SOLID actual bars, not the faded planned “phantom” trails; hover/detail unchanged.",
      },
    ],
  },
  {
    version: "2.225.0",
    date: "2026-07-23",
    title: "Foreman console: split the Activity tab into Pipeline + Activity",
    highlights: [
      {
        kind: "improvement",
        text: "The long Foreman console Activity tab is split in two: a new default “Pipeline” tab for the live ticket flow (intake, up-next queue, in-flight builds, coordinated releases, awaiting-approval), and “Activity” for the browseable feeds (loop metrics, grooming suggestions, event log). Much less scrolling.",
      },
    ],
  },
  {
    version: "2.224.8",
    date: "2026-07-23",
    title: "Foreman reuses an open PR instead of failing to ship",
    highlights: [
      {
        kind: "fix",
        text: "Fixed Foreman getting stuck re-parking a ticket that had a leftover open PR from an earlier review: the deliver/merge step now REUSES (and readies) the existing PR instead of trying to create a duplicate and erroring “a pull request already exists” (e.g. COSMOS-90). Same fix applied to the coordinated-release path.",
      },
    ],
  },
  {
    version: "2.224.7",
    date: "2026-07-23",
    title: "Undo/redo for Gantt reschedules",
    highlights: [
      {
        kind: "feature",
        text: "Rescheduling items on the timeline (dragging bars or resizing edges) can now be undone and redone — Undo/Redo buttons in the toolbar plus the usual ⌘/Ctrl-Z and ⌘/Ctrl-Y (or ⌘/Ctrl-Shift-Z) shortcuts.",
      },
    ],
  },
  {
    version: "2.224.6",
    date: "2026-07-23",
    title: "Dependencies lens: focus to just the linked items, cleaner arrows",
    highlights: [
      {
        kind: "improvement",
        text: "Turning on the Dependencies lens now filters the timeline down to ONLY the items that participate in a dependency, so you focus on the interdependent set. Connectors are drawn as clean right-angle (orthogonal) elbows instead of free-form curves.",
      },
    ],
  },
  {
    version: "2.224.5",
    date: "2026-07-23",
    title: "Trace dependencies on the Gantt — without the spaghetti",
    highlights: [
      {
        kind: "feature",
        text: "New Dependencies lens on the timeline. Off by default; turn it on and hover any bar to light up just that item’s links — upstream/blockers in amber, downstream/dependents in blue — while everything unrelated fades, so you trace one chain at a time instead of a web of lines.",
      },
      {
        kind: "improvement",
        text: "The solid actual bar is now clickable to open an item’s detail (previously only the faded planned trail was).",
      },
    ],
  },
  {
    version: "2.224.4",
    date: "2026-07-23",
    title: "Gantt: actual work is the solid bar, the plan is the trail",
    highlights: [
      {
        kind: "improvement",
        text: "On the timeline the SOLID bar is now an item’s actual work at its real dates; its plan renders behind as a faded trail — red if it slipped, amber if it started late, green if on/ahead. A slip reads as the solid actual bar sitting past a faded planned trail, instead of the whole bar being outlined red.",
      },
    ],
  },
  {
    version: "2.224.3",
    date: "2026-07-23",
    title: "Gantt shows planned vs actual at real dates",
    highlights: [
      {
        kind: "improvement",
        text: "The timeline now draws each item’s actual work as a slim track at its true calendar dates beneath the planned bar — green if it finished on/ahead, red if it slipped, with an amber lead-in for the delay before a late start. A month-late item reads as its actual bar sitting a month to the right, instead of a red smear clipped at the chart’s left edge.",
      },
      {
        kind: "fix",
        text: "New items created directly in an in-progress or done column no longer auto-stamp an actual start/finish of “now” — that was backfilling misleading completion dates during board setup and import. A genuine drag-to-done move still captures the date.",
      },
    ],
  },
  {
    version: "2.224.2",
    date: "2026-07-23",
    title: "Gantt shows a late start — and when you recovered from it",
    highlights: [
      {
        kind: "improvement",
        text: "On the timeline, an item that started later than its planned start now shows an amber lead-in at the front of its bar. Paired with the finish color, a bar that starts amber but stays green reads at a glance as “started late, recovered, delivered on time.” The tooltip spells it out (e.g. “Started 7d late — recovered ✓”).",
      },
    ],
  },
  {
    version: "2.224.1",
    date: "2026-07-23",
    title: "Clearer schedule slippage on the Gantt",
    highlights: [
      {
        kind: "improvement",
        text: "On the timeline, an item that finished late (or is still open past its projected end) now shows a full-height red bar trailing to the LEFT, and one that finished early shows a green bar extending to the RIGHT — the length is how many days late or early. Replaces the thin, hard-to-read line under the bar.",
      },
    ],
  },
  { version: "2.224.0", date: "2026-07-23", title: "Coordinated release COSMOS-141", highlights: [{ kind: "feature", text: "COSMOS-141 shipped as one coordinated release spanning 2 phases (COSMOS-142, COSMOS-143), delivered together under a single version rather than a string of separate updates." }] },
  {
    version: "2.223.2",
    date: "2026-07-22",
    title: "Coordinated same-file releases now actually ship",
    highlights: [
      {
        kind: "fix",
        text: "Fixed a git plumbing bug that stopped a coordinated multi-phase release from finishing its final merge — the merge ran in a temporary worktree but referenced a fetch marker that only exists in the main checkout, so it aborted every time (safely, never a half-release). Coordinated releases whose phases touch the same file now merge and ship as one version.",
      },
    ],
  },
  {
    version: "2.223.1",
    date: "2026-07-22",
    title: "Coordinated multi-phase releases that touch the same files now ship",
    highlights: [
      {
        kind: "fix",
        text: "Foreman can now autonomously ship a coordinated release whose phases edit the same file. Phases build as a stack — each on top of the previous — so the final merge composes cleanly instead of aborting on a conflict, and the safe “no half-release” guarantee holds throughout.",
      },
      {
        kind: "improvement",
        text: "Asking Foreman to rebuild a phase now works from any board column, and a rebuild that makes a release ready re-fires the coordinated ship on its own instead of waiting for another approval.",
      },
    ],
  },
  {
    version: "2.223.0",
    date: "2026-07-22",
    title: "Schedules now show slippage on their own",
    highlights: [
      {
        kind: "feature",
        text: "Every work item, milestone, and deliverable now has one clear set of dates — Planned Start/End and Actual Start/End — and the Gantt, Schedule, and Deliverables views color themselves by whether the actual finish beat the projected date. No more “Set baseline” step.",
      },
      {
        kind: "improvement",
        text: "Actual start is captured automatically the first time an item moves into an in-progress column, and you can always correct any of the four dates from the card’s new Planned / Actual groups.",
      },
      {
        kind: "fix",
        text: "Milestone schedule variance now compares the actual date against the current projected date (it previously ignored the actual date), so slipped milestones read correctly.",
      },
    ],
  },
  {
    version: "2.222.3",
    date: "2026-07-22",
    title: "Tables no longer shake on hover",
    highlights: [
      {
        kind: "fix",
        text: "Fixed a jitter where hovering near the boundary between two rows in a table (Deliverables and other data tables) made the row flicker/shake rapidly. The hover highlight no longer nudges the layout.",
      },
    ],
  },
  {
    version: "2.222.2",
    date: "2026-07-21",
    title: "A cleaner “What’s new” dialog",
    highlights: [
      {
        kind: "fix",
        text: "Opening “What’s new” no longer shows a stray highlight ring around the release notes — focus now lands on the button, so you can dismiss it in one click.",
      },
    ],
  },
  {
    version: "2.222.0",
    date: "2026-07-21",
    title: "The Foreman console is easier to navigate",
    highlights: [
      {
        kind: "improvement",
        text: "The Foreman console is now organized into tabs \u2014 Activity, Connections, Build behavior, and Automation \u2014 so you land on what Foreman is doing and find configuration where you expect it. Each tab is deep-linkable.",
      },
      {
        kind: "improvement",
        text: "Adding a skill is now one form: compose it with fields, or switch to Paste to drop in a SKILL.md and review the parsed fields before saving \u2014 no more separate create and import.",
      },
    ],
  },
  {
    version: "2.221.0",
    date: "2026-07-21",
    title: "See how reliably Foreman is delivering",
    highlights: [
      {
        kind: "feature",
        text: "The Foreman console has a new \"Delivery convergence\" card: convergence rate, iterations to converge, invariant-violation rate, and cost per convergence \u2014 computed from a durable, replayable record of every build loop. It answers \"is Foreman getting better or worse at shipping?\" at a glance.",
      },
      {
        kind: "improvement",
        text: "Behind the scenes: in shadow mode Foreman now measures whether its convergence logic agrees with what the build daemon actually does, so we can trust it before it ever drives builds itself.",
      },
    ],
  },
  {
    version: "2.220.0",
    date: "2026-07-20",
    title: "Groundwork for a self-monitoring build engine",
    highlights: [
      {
        kind: "improvement",
        text: "Behind the scenes: Foreman now keeps a durable, replayable record of each ticket's build loop. There is no user-facing change yet -- it quietly observes what the build engine does so we can measure and improve delivery reliability over time.",
      },
    ],
  },
  {
    version: "2.219.1",
    date: "2026-07-20",
    title: "Screen readers can find the notifications bell",
    highlights: [
      {
        kind: "fix",
        text: "The notifications bell in the top bar now has an accessible name, so screen readers announce it as “Notifications” (including your unread count when you have unread items).",
      },
    ],
  },
  {
    version: "2.219.0",
    date: "2026-07-20",
    title: "Foreman build agents are now project- and org-aware",
    highlights: [
      {
        kind: "feature",
        text: "Foreman\u2019s build agents now load project Skills, a project system prompt, in-app tools, and safety guardrails on every build \u2014 so they follow this codebase\u2019s conventions instead of re-deriving them each time. Manage it all from the console: create or import Skills, add remote (https) MCP tool servers, and set a per-org system-prompt addition, with a per-org on/off. Ships with a starter set of cosmos-v2 skills.",
      },
    ],
  },
  {
    version: "2.218.1",
    date: "2026-07-20",
    title: "Supervisor status right on the ticket",
    highlights: [
      {
        kind: "improvement",
        text: "A work item\u2019s detail panel now shows the Foreman supervisor\u2019s latest take on that ticket \u2014 close-as-delivered, requeue, dedup, or escalate \u2014 with an Apply button for dry-run proposals and Undo for actions already taken, without leaving the ticket.",
      },
    ],
  },
  {
    version: "2.218.0",
    date: "2026-07-20",
    title: "Foreman supervisor: apply and undo from the console, fully UI-configured",
    highlights: [
      {
        kind: "improvement",
        text: "The Foreman supervisor is now driven entirely from the console — no environment variables. In the activity feed you can Apply a dry-run proposal to act on it, or Undo a live action (it reopens the PR and moves the card back). The settings card now explains what every option does — the three modes, each grooming behavior, and the confidence/limit knobs.",
      },
    ],
  },
  {
    version: "2.217.0",
    date: "2026-07-19",
    title: "Foreman supervisor: configurable self-grooming for the board",
    highlights: [
      {
        kind: "feature",
        text: "Foreman now has a supervisor that grooms the parked side of the board — it can close drafts already delivered on main, re-queue builds that failed on since-fixed issues, flag duplicates, and escalate questions to you. Configure it per-org from the Foreman console (off / dry-run / live, plus per-behavior toggles), and watch what it does in the new Supervisor activity feed. Ships in dry-run so it only proposes, never changes anything, until you switch it to live.",
      },
    ],
  },
  {
    version: "2.216.4",
    date: "2026-07-19",
    title: "Feedback Automation points you to the right Claude setup",
    highlights: [
      {
        kind: "fix",
        text: "The Feedback Automation ‘connect a Claude subscription’ notice now links to the Foreman connect page — where the triage Claude actually lives — instead of Settings → AI, and the copy reads ‘Connect Claude for Foreman.’",
      },
    ],
  },
  {
    version: "2.216.3",
    date: "2026-07-19",
    title: "Foreman’s approval recommendations now judge the whole change",
    highlights: [
      {
        kind: "fix",
        text: "The Foreman console’s per-item AI Analysis used to see only the first part of a larger pull request and then flag the hidden remainder as a “gap,” recommending Rework even when every acceptance criterion was met. It now condenses the diff so every changed line is included, never counts an omission against the change, and recommends Approve when the work satisfies the ticket with passing checks.",
      },
    ],
  },
  {
    version: "2.216.2",
    date: "2026-07-19",
    title: "Sidebar toggle now reads clearly to screen readers",
    highlights: [
      {
        kind: "fix",
        text: "The sidebar collapse/expand button now has an accessible name that reflects its action and state — screen readers announce “Collapse sidebar” or “Expand sidebar” instead of just “Button”.",
      },
    ],
  },
  {
    version: "2.216.1",
    date: "2026-07-19",
    title: "Empty Kanban columns no longer look broken",
    highlights: [
      {
        kind: "fix",
        text: "A project board column with no cards now shows a subtle, centered “No items” placeholder instead of appearing empty and broken.",
      },
    ],
  },
  {
    version: "2.216.0",
    date: "2026-07-18",
    title: "Foreman authenticates to GitHub with your connected token",
    highlights: [
      {
        kind: "improvement",
        text: "When a GitHub token is connected in Foreman settings, the delivery daemon now uses it for all of its git and pull-request work (fetch, push, open, merge) instead of the host GitHub CLI login. To let Foreman merge its own PRs, the token needs Contents and Pull requests write plus Administration; the settings card lists exactly what to grant.",
      },
    ],
  },
  {
    version: "2.215.0",
    date: "2026-07-18",
    title: "In-app guidance for the Foreman GitHub token",
    highlights: [
      {
        kind: "improvement",
        text: "The GitHub-for-Foreman card now spells out exactly how to create the token and which repository permissions to grant (Pull requests, Contents, and optional Checks/Actions), so you can set it up without leaving the page.",
      },
    ],
  },
  {
    version: "2.214.0",
    date: "2026-07-18",
    title: "Connect GitHub for Foreman's PR analysis",
    highlights: [
      {
        kind: "feature",
        text: "You can now connect a GitHub token for Foreman in the console, alongside its Claude subscription. Foreman uses it to read pull requests for the AI analysis and Approve/Rework recommendations. Paste a fine-grained, read-only token; it is validated and stored encrypted. Until one is connected, those panels correctly say they couldn't analyze the PR.",
      },
    ],
  },
  {
    version: "2.213.0",
    date: "2026-07-17",
    title: "Watch Foreman work in real time",
    highlights: [
      {
        kind: "improvement",
        text: "The Foreman console now shows what the delivery agent is doing as it happens: the in-flight ticket's phase (building, checks, repair, review, shipping) and its live progress update the instant they change, with no refresh. Large tickets that need more than one work session show their segment and elapsed time, so you can watch steady progress.",
      },
    ],
  },
  {
    version: "2.212.0",
    date: "2026-07-17",
    title: "Reset a forgotten password",
    highlights: [
      {
        kind: "feature",
        text: "Forgot your password? There's now a \"Forgot password?\" link on the sign-in screen for email & password accounts: we email you a secure link that expires in an hour and can be used once to set a new password. Admins and owners can also send a reset link to a teammate from the Team page. People who sign in with Google or SSO don't have a password to reset, and are told so clearly.",
      },
    ],
  },
  {
    version: "2.211.2",
    date: "2026-07-17",
    title: "Boards move in real time during automated delivery",
    highlights: [
      {
        kind: "improvement",
        text: "Your project board now updates live while Foreman works a ticket. Cards move through the columns — In Progress, Review, Done — the moment the daemon advances them, with no manual refresh.",
      },
    ],
  },
  {
    version: "2.210.1",
    date: "2026-07-16",
    title: "Settings & membership update live",
    highlights: [
      {
        kind: "improvement",
        text: "Settings now update in real time. When an admin changes organization settings, feedback automation and intake policy, a member's role, or their work-role assignments, every other open Settings view refreshes the instant it happens — no manual reload — so two admins working at once always see the same, current configuration.",
      },
    ],
  },
  {
    version: "2.208.1",
    date: "2026-07-16",
    title: "The Foreman console updates live",
    highlights: [
      {
        kind: "improvement",
        text: "The Foreman console now updates in real time. Approving, Reworking, or Rebuilding a parked ticket — and the build-status moves that follow — refresh the Awaiting-approval, In-flight, and event lists the instant they happen, and the change also shows up on the board, with no manual refresh and no waiting on a poll.",
      },
    ],
  },
  {
    version: "2.206.1",
    date: "2026-07-16",
    title: "Epics ship as one coordinated release",
    highlights: [
      {
        kind: "feature",
        text: "Large feature epics are now automatically split into ordered phases before building, and those phases ship together as ONE coordinated release — a single version, tag, and changelog entry in dependency order — instead of a string of separate updates. If any phase can't complete, the whole release holds rather than going out half-finished. Small, incremental tickets are unaffected and still ship on their own.",
      },
      {
        kind: "improvement",
        text: "The Foreman console now shows each coordinated epic's phase readiness — how many phases are ready, pending, or failed, and whether the release is holding, shipping, or blocked.",
      },
    ],
  },
  {
    version: "2.206.0",
    date: "2026-07-16",
    title: "Duplicate/scope intake checks + self-updating delivery daemon",
    highlights: [
      { kind: "feature", text: "Feedback intake now detects near-duplicate requests and links them to the existing item (merging votes) instead of opening a second ticket, and routes out-of-scope or decision-required feedback to a human instead of the automated build queue. Nonsense is rejected." },
      { kind: "improvement", text: "The autonomous delivery daemon now restarts itself after shipping a change to its own code, so fixes to the delivery pipeline take effect immediately instead of waiting for a manual restart." },
    ],
  },
  {
    version: "2.205.0",
    date: "2026-07-15",
    title: "On-demand AI analysis of pending changes + smarter release versioning",
    highlights: [
      {
        kind: "feature",
        text: "Each item awaiting approval now has an AI Analysis action that checks the built change against the original ticket's requirements and acceptance criteria, returning a per-criterion met/partial/missing report with gaps and risks, cached per revision. Items with no built change disable the action.",
      },
      {
        kind: "improvement",
        text: "Automatic release versioning now follows SemVer intent even when a change has to be rebased before merging: feature work bumps the minor version and bug fixes bump the patch version, instead of defaulting everything to a patch.",
      },
    ],
  },
  {
    version: "2.204.8",
    date: "2026-07-15",
    title: "Reliable delivery of multi-phase changes",
    highlights: [
      {
        kind: "improvement",
        text: "When a large feature or fix is split into several linked tickets, approving them one after another now just works. If a later phase was built before an earlier one shipped, the system automatically rebases it onto the latest code and re-numbers the release before merging, instead of stalling on a merge conflict that previously needed a manual rebuild and re-approval. Linked phases can also be grouped into one coordinated release so an epic ships as a single version rather than a string of patches.",
      },
    ],
  },
  {
    version: "2.204.6",
    date: "2026-07-15",
    title: "Human triage for lower-trust feedback",
    highlights: [
      {
        kind: "improvement",
        text: "Automatic feedback triage now considers who filed a request before building it. Feedback from lower-trust roles — guests and view-only members — is routed to a teammate for a quick human look first, instead of flowing straight into the automated build queue; ordinary members and above are unaffected. The person who filed it is notified that a teammate will review it, every decision is recorded in the audit log, and which roles are allowed to auto-trigger a build is configurable per organization.",
      },
    ],
  },
  {
    version: "2.204.5",
    date: "2026-07-15",
    title: "Fair-share limits on automatic feedback triage",
    highlights: [
      {
        kind: "improvement",
        text: "Automatic feedback triage now shares the build queue fairly. Per-person and per-organization limits, an overall queue-depth ceiling, and a build-capacity budget keep any single flurry of requests from monopolizing the automated builders — and re-filing the same request over and over is recognized and collapsed instead of piling up. Anything held back stays open and is picked up automatically as capacity frees, and the person who filed it sees a clear note that their request is queued. Normal-volume feedback is unaffected.",
      },
    ],
  },
  {
    version: "2.204.4",
    date: "2026-07-15",
    title: "Sharper eye on risky feedback",
    highlights: [
      {
        kind: "improvement",
        text: "The feedback safety gate now has a second, smarter layer. After the fast automatic checks, a security reviewer takes a closer look at anything that would otherwise be auto-built, so cleverly disguised attempts to manipulate the coding agent or sneak in sabotaging changes get caught and routed to a human instead. It only ever adds caution — it can hold a request for review but never waves one through that the first checks stopped — and if it's ever unavailable your feedback keeps flowing exactly as before. Ordinary requests are unaffected.",
      },
    ],
  },
  {
    version: "2.204.3",
    date: "2026-07-15",
    title: "Safer feedback intake before auto-triage",
    highlights: [
      {
        kind: "improvement",
        text: "Feedback now passes a safety gate before it can be auto-triaged into the backlog. Submissions that try to manipulate the coding agent, ask for destructive or sabotaging changes, touch high-risk areas (auth, billing, secrets, dependencies), or paste in a secret are routed to a human reviewer instead of being built automatically — and unsafe content is declined. If your request is held or declined you'll get a notification explaining why, and every intake decision is recorded in the audit log.",
      },
    ],
  },
  {
    version: "2.204.2",
    date: "2026-07-14",
    title: "AI approval recommendations in the Foreman console",
    highlights: [
      {
        kind: "feature",
        text: "Every card in the Foreman console's Awaiting-approval list now shows an AI recommendation — Approve, Rework, or Rebuild — with a one-line rationale. For a built change, Foreman reviews the actual pull request (its diff, CI results, and why it was parked) and tells you whether it's ready to ship; for an item that never produced a PR, it recommends Rebuild because there's nothing to approve.",
      },
    ],
  },
  {
    version: "2.204.1",
    date: "2026-07-14",
    title: "Clearer Foreman console controls",
    highlights: [
      {
        kind: "improvement",
        text: "Every button in the Foreman console now has a hover tooltip spelling out exactly what it does, and every action that changes state asks you to confirm first. Approve's confirmation makes it unmistakable that it merges the PR and deploys to live production (health-gated, with automatic rollback).",
      },
      {
        kind: "improvement",
        text: "Rework and Rebuild are no longer ambiguous: Rework resumes the existing build with your guidance, while Rebuild throws the current build away and starts fresh — the labels, tooltips, and confirmations now say so plainly. The \"Open PR\" button is now labeled \"Link to PR\" to make clear it just opens the pull request read-only.",
      },
    ],
  },
  {
    version: "2.204.0",
    date: "2026-07-14",
    title: "Re-add teammates cleanly, and offboard for real",
    highlights: [
      {
        kind: "improvement",
        text: "Re-inviting someone who already has an account just works now — instead of an error, they're added back to the team the next time they sign in (with whatever login they already use). No need to guess which sign-in method to pick.",
      },
      {
        kind: "feature",
        text: "Platform admins can permanently offboard a user account: it revokes access across every organization and frees the email to be invited fresh, while the person's past work is preserved (shown as \"Deleted user\") — nothing is orphaned.",
      },
    ],
  },
  {
    version: "2.203.0",
    date: "2026-07-13",
    title: "Send invitations from your own domain",
    highlights: [
      {
        kind: "feature",
        text: "Set up email delivery in Settings → Organization: connect Resend with your verified domain, and invitations send from your own branded address (e.g. invites@yourdomain.com) instead of the inviter's personal Gmail — so they reach the inbox instead of spam. Includes a one-click \"Send test\" to confirm delivery before you turn it on.",
      },
    ],
  },
  {
    version: "2.202.1",
    date: "2026-07-13",
    title: "Your theme follows you, not the browser",
    highlights: [
      {
        kind: "fix",
        text: "Your theme (\"skin\") is now saved to your account instead of just the browser — so it follows you across devices, and a freshly-invited teammate signing in on a shared computer gets the organization's default theme instead of inheriting the previous person's.",
      },
    ],
  },
  {
    version: "2.202.0",
    date: "2026-07-13",
    title: "Invite teammates by email + password",
    highlights: [
      {
        kind: "feature",
        text: "Invite teammates with either single sign-on (Google/Microsoft) or an email + password. Email/password invitees receive a one-time temporary password with their invite and must set their own at first sign-in.",
      },
      {
        kind: "feature",
        text: "Require multi-factor authentication per invite — the invitee is walked through MFA enrollment on first sign-in, before they reach the app.",
      },
    ],
  },
  {
    version: "2.201.0",
    date: "2026-07-13",
    title: "A sharper Cosmo chat",
    highlights: [
      {
        kind: "improvement",
        text: "Conversations name themselves. After your first exchange, Cosmo titles the chat with a short summary — no more a sidebar full of \"New conversation.\"",
      },
      {
        kind: "fix",
        text: "Tool-call steps no longer spin forever. Finished steps show as done — including when you reopen an earlier conversation.",
      },
      {
        kind: "feature",
        text: "When Cosmo creates or updates something — a work item, note, meeting, or project — it now appears in the chat as a clickable card that takes you straight to it.",
      },
    ],
  },
  {
    version: "2.200.1",
    date: "2026-07-13",
    title: "Foreman connections now power the daemon",
    highlights: [
      {
        kind: "fix",
        text: "Connecting a Claude subscription for Foreman now actually drives autonomous delivery. The connection saved correctly, but the daemon couldn't use it — so builds stayed parked and the console read \"not responding.\" Fixed: a freshly connected Foreman starts working right away.",
      },
    ],
  },
  {
    version: "2.200.0",
    date: "2026-07-13",
    title: "Foreman gets its own Claude connection — plus a sharper assistant",
    highlights: [
      {
        kind: "feature",
        text: "Foreman now runs on its own dedicated Claude subscription. Connect it on the Foreman console — separate from your organization and personal AI connections — so autonomous delivery keeps running on its own capacity.",
      },
      {
        kind: "improvement",
        text: "The Cosmo assistant now knows who it's talking to, so \"assign this to me\" just works, and it resolves projects by loose name — say \"Acme Corp\" and it maps to your ACME project.",
      },
      {
        kind: "feature",
        text: "Organization owners can raise their data classification in Settings → Organization; lowering it (which relaxes AI content controls) stays with platform administrators.",
      },
    ],
  },
  {
    version: "2.199.1",
    date: "2026-07-12",
    title: "Refining a parked build no longer discards it",
    highlights: [
      {
        kind: "fix",
        text: "A comment that only mentions rebuilding in passing — like “tweak the copy, no need to rebuild everything” or “let's not start over, just fix the header” — now resumes Foreman's parked build with your instructions instead of throwing it away and starting from scratch. Rebuild only fires when the whole comment is the command itself (“rebuild”, “start over”, “please rebuild”).",
      },
    ],
  },
  {
    version: "2.199.0",
    date: "2026-07-12",
    title: "Foreman plans its own queue — and takes rework orders",
    highlights: [
      {
        kind: "feature",
        text: "To-do is now Foreman's curated \"up next\" queue: a planner pass promotes the highest-priority backlog tickets (weighing votes, severity, bugs vs features, and age) with a visible one-line why. Move a ticket out of To-do and Foreman respects the demotion until the ticket changes (or a week passes). Foreman console: new Up-next section shows the planned queue in claim order; parked builds gain a Rework button — type follow-up instructions and Foreman resumes the same session.",
      },
      {
        kind: "fix",
        text: "Tickets placed in To-do were never actually claimed; Approve now lights up on builds parked before v2.198.",
      },
    ],
  },
  {
    version: "2.198.0",
    date: "2026-07-12",
    title: "Talk to Foreman on its tickets",
    highlights: [
      {
        kind: "feature",
        text: "Comment “approve” (or “lgtm”, “ship it”) on a parked Foreman ticket to merge its pull request right away — deploy follows on the next pass, and no @Foreman mention is needed since a comment on a parked ticket is already talking to it. Any other comment resumes the exact same working session against that PR instead of starting over, and “rebuild” discards the attempt for a fresh one — the Foreman console's review cards now have a one-click “Approve” button to match.",
      },
    ],
  },
  {
    version: "2.197.0",
    date: "2026-07-12",
    title: "Assign every role from the Team page",
    highlights: [
      {
        kind: "feature",
        text: "Each member's row on the Team page now shows their base role plus chips for every work role they hold, so you can see everyone's access at a glance. A new Manage roles dialog sets both the base tier and any built-in or custom roles in one place — no more hopping over to Roles & Access to grant a single role.",
      },
    ],
  },
  {
    version: "2.195.0",
    date: "2026-07-11",
    title: "Roles you can start with",
    highlights: [
      {
        kind: "feature",
        text: "Every org now ships with eight ready-made work roles — Project Manager, Contributor, Reviewer, Operations, Finance, Analyst, Client, and Compliance — so you can assign sensible permissions from day one instead of building roles from scratch. The Roles & Access page now shows the exact permissions behind every role, including the base org roles, and any role can be cloned into a new custom one to fine-tune.",
      },
    ],
  },
  {
    version: "2.193.0",
    date: "2026-07-11",
    title: "Bigger profile pictures, clearer guidance",
    highlights: [
      {
        kind: "improvement",
        text: "You can now upload a full-size profile photo — pick anything up to 25MB and we resize it for you automatically. The uploader used to say “up to 200KB”, which turned people away from photos that would actually have worked fine.",
      },
    ],
  },
  {
    version: "2.192.0",
    date: "2026-07-11",
    title: "Timeline dates stay put while you scroll",
    highlights: [
      {
        kind: "fix",
        text: "On the Timeline (Gantt) board, the date row now stays pinned to the top while you scroll down through the chart — so you can always tell which dates the bars line up with. It used to slip out of view after the first screenful.",
      },
    ],
  },
  {
    version: "2.191.0",
    date: "2026-07-11",
    title: "Calmer chat timestamps",
    highlights: [
      {
        kind: "improvement",
        text: "Chat and DM timestamps now read to the minute instead of the second, and they no longer repeat on every message — you'll see a time on the first message of the day and again after a few hours of quiet, so a quick back-and-forth stays clean. Need the exact time on a specific message? Just click it to reveal the full timestamp, down to the second.",
      },
    ],
  },
  {
    version: "2.190.1",
    date: "2026-07-11",
    title: "Foreman gets a hard hat",
    highlights: [
      {
        kind: "improvement",
        text: "Foreman traded the robot icon for a hard hat — a flat, modern glyph on its ticket-comment avatar and across the console, sidebar, dashboard card, and settings.",
      },
    ],
  },
  {
    version: "2.190.0",
    date: "2026-07-11",
    title: "“Assigned to me” on the backlog",
    highlights: [
      {
        kind: "feature",
        text: "The Backlog board now has the same one-click “Assigned to me” toggle as your Sprint and Kanban boards — press it to narrow the whole planner down to just your items, press it again to bring everything back. It works alongside “Hide done”, and the button lights up while it's active so you always know what you're looking at.",
      },
    ],
  },
  {
    version: "2.189.0",
    date: "2026-07-11",
    title: "Foreman gets a cockpit",
    highlights: [
      {
        kind: "feature",
        text: "Autonomous delivery now has a home: a dedicated Foreman console shows live status, what's building right now, and lets you approve or requeue anything parked for review — plus a quick-glance pulse card right on your dashboard. If the daemon ever goes quiet, a watchdog alert lets you know.",
      },
    ],
  },
  {
    version: "2.188.0",
    date: "2026-07-11",
    title: "Drill into your Sprint Dashboard by assignee",
    highlights: [
      {
        kind: "feature",
        text: "On the Sprint Dashboard, the Assignee Workload chart is now clickable — click a teammate's bar to see the exact tickets making up their workload, then close it to jump right back to the dashboard. This rounds out drill-down across the whole dashboard, alongside the metric cards and the status and priority charts.",
      },
    ],
  },
  {
    version: "2.187.0",
    date: "2026-07-11",
    title: "Admins can edit any feedback item",
    highlights: [
      {
        kind: "improvement",
        text: "On the feedback board, admins can now edit the title and details of any feature request or bug report — not just triage its status or delete it. You still see who submitted each item (\"Reported by …\"), and regular members can still edit and delete only the items they filed. All of this is enforced on the server, so no one can change someone else's feedback without permission.",
      },
    ],
  },
  {
    version: "2.186.0",
    date: "2026-07-11",
    title: "Select and move several cards at once",
    highlights: [
      {
        kind: "feature",
        text: "On a board you can now grab several cards at once and move, assign, re-prioritize, or delete them together. Cmd/Ctrl-click cards to pick them one by one, or click one card and Shift-click another to select the whole run in between — great for clearing out a long \"To do\" column. Selected cards are highlighted, and clicking an empty part of the board clears the selection.",
      },
    ],
  },
  {
    version: "2.185.1",
    date: "2026-07-11",
    title: "Steadier issues table on right-click",
    highlights: [
      {
        kind: "fix",
        text: "Right-clicking a row in the Issues table (or any data table) to open its actions menu no longer jerks the list up or down — the rows stay exactly where they were while the menu opens and after it closes.",
      },
    ],
  },
  {
    version: "2.185.0",
    date: "2026-07-11",
    title: "Search the assignee picker too",
    highlights: [
      {
        kind: "feature",
        text: "Assigning people to an issue is now a type-to-filter search, matching the parent-issue picker — open the Assignees dropdown on an issue and start typing a name or email to narrow a long member list instead of scrolling. You can still pick several people (the first stays the primary assignee), the popup stays open as you check them off, and clearing the box brings everyone back. Handy for orgs with lots of members.",
      },
    ],
  },
  {
    version: "2.184.1",
    date: "2026-07-11",
    title: "Clearer feedback screenshot uploads",
    highlights: [
      {
        kind: "fix",
        text: "Attaching a screenshot to feedback now tells you exactly what went wrong when an upload fails — too large, unsupported file type, rate-limited, or a connection problem — instead of a blanket “Couldn't upload”. Screenshots with spaces and colons in the name (like the default macOS “Screenshot … at 2:27 PM.png”) upload reliably, and failures are now logged with their reason so they're easier to track down.",
      },
    ],
  },
  {
    version: "2.184.0",
    date: "2026-07-11",
    title: "Duplicate an issue into an editable draft",
    highlights: [
      {
        kind: "feature",
        text: "Duplicating an issue from the Issues list now opens a pre-filled “Duplicate issue” draft — title, description, labels, priority, assignees, type, and more copied from the original — so you can tweak just what's different before creating. Saving makes a brand-new issue with its own ID; comments, activity, and status are never carried over. Great for filing lots of similar tickets without retyping.",
      },
    ],
  },
  {
    version: "2.183.0",
    date: "2026-07-11",
    title: "Tune autonomous delivery's parallelism from Settings",
    highlights: [
      {
        kind: "feature",
        text: "Settings → Feedback automation now has a Parallel builds control (1-3) for how many tickets autonomous delivery works at once. Changes apply live — no restarts. Two is the recommended sweet spot; shipping always stays one-at-a-time for safety.",
      },
    ],
  },
  {
    version: "2.182.0",
    date: "2026-07-11",
    title: "Search your feedback, with a clearer “no results”",
    highlights: [
      {
        kind: "improvement",
        text: "A reminder that the feedback board is searchable: type in the search box to find feature requests and bug reports by title or description (and filter by type) instead of scrolling and eyeballing the list. And when a search turns up nothing, the empty message now names exactly what you searched for, so it's obvious the term simply had no matches.",
      },
    ],
  },
  {
    version: "2.181.0",
    date: "2026-07-11",
    title: "Feedback shows “In review” distinctly",
    highlights: [
      {
        kind: "improvement",
        text: "Feedback whose fix is built and waiting for a human to approve now shows as “In review” instead of “In progress” — so you can tell at a glance what's actively being worked versus what's waiting on you.",
      },
    ],
  },
  {
    version: "2.180.0",
    date: "2026-07-11",
    title: "Get a heads-up when your feedback gets picked up",
    highlights: [
      {
        kind: "feature",
        text: "When a feature request or bug report you submitted is automatically triaged into the backlog, you now get a notification — in the bell, and as a web push if you've enabled them — so you know it was seen and is being worked on without having to watch the feedback board. The alert names the ticket your feedback became and links straight back to it.",
      },
    ],
  },
  {
    version: "2.179.0",
    date: "2026-07-11",
    title: "Dependency links can't loop back on themselves anymore",
    highlights: [
      {
        kind: "improvement",
        text: "Linking work items as dependencies now refuses to create a circular dependency. If you try to add a \"blocks\" / \"blocked by\" / \"predecessor\" / \"successor\" link that would make two items each wait on the other — directly or through a longer chain (A → B → C → A) — the link is rejected with a clear message instead of quietly producing a deadlock the schedule can never resolve. Adding the exact same link twice is blocked too. \"Relates to\" and \"duplicates\" stay unrestricted since they carry no ordering, and the dependency map still flags any loops that already exist in imported data.",
      },
    ],
  },
  {
    version: "2.178.0",
    date: "2026-07-11",
    title: "The timeline remembers what you collapsed",
    highlights: [
      {
        kind: "improvement",
        text: "Collapsing an epic or story on the interactive timeline (Gantt) now sticks. Fold up a branch to focus on the big picture, then move to another board or reload the page — when you come back to the timeline, it's exactly how you left it instead of springing fully open again. The state is remembered per board for the rest of your browser session, and nested collapses are preserved: expanding an epic brings its stories back in whatever collapsed/expanded state they were in.",
      },
    ],
  },
  {
    version: "2.177.0",
    date: "2026-07-11",
    title: "Set an issue's cycle right when you create it",
    highlights: [
      {
        kind: "improvement",
        text: "The \"New issue\" dialog now lets you drop a new item straight into a cycle (sprint or Program Increment) at creation time — no need to create the issue first and then move it. The cycle picker appears whenever the selected project has cycles and stays optional, so nothing changes for the quick title-only path. This brings the dialog in line with the other creation surfaces and with what you can already edit after an issue exists: cycle, priority, assignees, and due date are all settable up front.",
      },
    ],
  },
  {
    version: "2.176.0",
    date: "2026-07-11",
    title: "Classification banners follow real DoD marking policy",
    highlights: [
      {
        kind: "improvement",
        text: "Project classification banners now render dissemination controls in the official Department of War / DoD format — the classification and its controls are joined with \"//\" and no stray spaces (e.g. \"CUI//NOFORN\" instead of \"CUI // NOFORN\"), and the full marking is announced to screen readers. Banner colors are documented against authoritative sources (the SF 703/704/705 classified cover sheets and the CUI program under DoDI 5200.48 / 32 CFR 2002): UNCLASSIFIED is green, CUI is purple, and CONFIDENTIAL is blue — red stays reserved for SECRET. FOUO remains retired in favor of CUI.",
      },
    ],
  },
  {
    version: "2.175.0",
    date: "2026-07-11",
    title: "Manage project tabs right where you see them",
    highlights: [
      {
        kind: "improvement",
        text: "Every project tab now shows a ⋯ menu right on the tab, so renaming, deleting, reordering, hiding, and setting your default view are one click away instead of hidden behind a hover. Right-click a tab for the same menu, and it's fully keyboard-accessible — closing on Escape or an outside click. Editing a board's name still needs manage permission; reordering and hiding tailor your own view and persist across reloads.",
      },
    ],
  },
  {
    version: "2.174.2",
    date: "2026-07-11",
    title: "Duplicating an item is click-safe",
    highlights: [
      {
        kind: "fix",
        text: "Duplicating a work item now behaves the same no matter how fast or how many times you click Duplicate. Rapid or repeated clicks resolve to a single, well-defined duplication instead of quietly kicking off overlapping copies — so you'll always get the \"copy the sub-items too?\" prompt when an item has sub-items, and never end up with a half-finished duplicate.",
      },
    ],
  },
  {
    version: "2.174.0",
    date: "2026-07-11",
    title: "Cosmo can now act on everything",
    highlights: [
      {
        kind: "feature",
        text: "Cosmo's toolbox grew from a handful of surfaces to full coverage of the platform: 44 new actions across OKRs (objectives, key results, check-ins, ticket links), projects, sprint updates & completion, milestones, the risk/blocker/deliverable/change registers, feedback, meetings, goals & KPIs, ticket dependencies, boards, documents, and CRM — every one permission-gated and classification-aware. Cosmo also introduces itself properly now and describes what it can do from its real tool list.",
      },
    ],
  },
  {
    version: "2.173.0",
    date: "2026-07-10",
    title: "Everything on the Release Timeline is clickable",
    highlights: [
      {
        kind: "improvement",
        text: "The Release Timeline is no longer a dead-end snapshot — every increment, deliverable, and milestone on it is now a real link. Click one to jump straight to its detail view and edit it (deliverables and milestones open their detail drawer already focused on that item), and right-click any of them for the same \"Open\" / \"Open in new tab\" menu you get elsewhere. Middle-click and ⌘/Ctrl-click open in a new tab too, so references behave consistently across every board.",
      },
    ],
  },
  {
    version: "2.172.2",
    date: "2026-07-11",
    title: "Readable in every light/dark combination",
    highlights: [
      {
        kind: "fix",
        text: "Text no longer washes out when your OS theme and your app theme disagree — ticket descriptions, triage notes, chat content, and every other dark-mode-styled element now follow the theme you picked in the app, not your operating system. If your OS was in dark mode while the app was in light mode, bold text could literally render white-on-white; that whole class of mismatch is fixed at the root.",
      },
    ],
  },
  {
    version: "2.172.1",
    date: "2026-07-11",
    title: "Voice wake-up is rock-solid",
    highlights: [
      {
        kind: "fix",
        text: "The “Hey Cosmo” microphone session no longer restarts behind the scenes while you use the app — wake-up responds reliably, and the “Listening…” pill now always turns off when you click it, even with the assistant open.",
      },
    ],
  },
  {
    version: "2.172.0",
    date: "2026-07-10",
    title: "Filter the timeline by your custom fields",
    highlights: [
      {
        kind: "improvement",
        text: "Custom fields you've defined for a project now filter the Release Timeline / Gantt too — pick a value (or flip a checkbox field on) in the filter bar and the chart narrows to matching items, exactly like filtering by sprint or assignee on the board. Custom-field filtering already worked on the Kanban board; now every board view honors it.",
      },
    ],
  },
  {
    version: "2.171.1",
    date: "2026-07-11",
    title: "\"Hey Cosmo\" hears you properly",
    highlights: [
      {
        kind: "fix",
        text: "The wake word now recognizes how speech-to-text actually hears you — \"Hey, Cosmo.\", \"hey cosmos\", even \"a cosmo\" all wake the assistant — and the chat reliably opens with the mic live, including the very first time the panel loads.",
      },
    ],
  },
  {
    version: "2.171.0",
    date: "2026-07-11",
    title: "Talk to Cosmo — hands-free",
    highlights: [
      {
        kind: "feature",
        text: "Say \"Hey Cosmo\" and the assistant opens with the mic already live — speak your message and end with \"send it\" to send it. A mic button in the chat input starts dictation any time, the input shows the live transcript while you talk, and you can set your own send phrase under Preferences → Voice send phrase.",
      },
    ],
  },
  {
    version: "2.170.0",
    date: "2026-07-10",
    title: "Search inside long dropdowns",
    highlights: [
      {
        kind: "feature",
        text: "Picking a parent issue is now a type-to-filter search instead of an endless scroll — start typing a ticket number or title and the list narrows to matches (case-insensitive) as you go, with full keyboard navigation. Clearing the box brings the whole list back. Handy on projects with hundreds of issues.",
      },
    ],
  },
  {
    version: "2.169.2",
    date: "2026-07-10",
    title: "Say \"Hey Cosmo\"",
    highlights: [
      {
        kind: "improvement",
        text: "Voice wake-up now answers to \"Hey Cosmo\" — matching your assistant's name — and the sidebar toggle and listening indicator say so. The old \"Hey COSMOS\" phrase still works.",
      },
    ],
  },
  {
    version: "2.169.0",
    date: "2026-07-10",
    title: "⌘K searches everything now",
    highlights: [
      {
        kind: "feature",
        text: "The ⌘K / Ctrl-K command palette is now a true global search: alongside projects, work items, contacts and notes, it finds documents, OKRs, goals, KPIs, boards, milestones, meetings, people, partners, products and every PM register item (risks, deliverables, blockers, change requests, CLINs) — grouped by type, keyboard-navigable, and jumping straight to whatever you pick. Type “>” for the full list of actions and quick-jumps.",
      },
    ],
  },
  {
    version: "2.168.2",
    date: "2026-07-10",
    title: "Chat opens in the slide-over, everywhere",
    highlights: [
      {
        kind: "fix",
        text: "Opening Chat from the ⌘K command palette now docks the chat slide-over in place — keeping your current page in view — instead of jumping to the old standalone chat page. The topbar, mobile nav and sidebar already did this; the command palette now matches.",
      },
    ],
  },
  {
    version: "2.168.1",
    date: "2026-07-10",
    title: "Cosmo gets a face",
    highlights: [
      {
        kind: "improvement",
        text: "Cosmo — your agentic AI chat assistant — now has its own avatar: a little astronaut waving from a starfield that re-tints live with your theme and accent color.",
      },
    ],
  },
  {
    version: "2.168.0",
    date: "2026-07-10",
    title: "Filter feedback by several statuses at once",
    highlights: [
      {
        kind: "improvement",
        text: "The Feedback list's status filter is now multi-select: tap the status chips to show, say, Open and In-progress together instead of one at a time. It combines with the Feature/Bug type filter, and a Clear button (or unticking every chip) brings back the full list.",
      },
    ],
  },
  {
    version: "2.167.0",
    date: "2026-07-10",
    title: "Meet Foreman — @-mention the delivery agent on any ticket",
    highlights: [
      {
        kind: "feature",
        text: "The autonomous delivery agent now has a face and a handle: Foreman comments on tickets as itself, and owners/admins can @-mention Foreman in a ticket's comments to steer it — give build instructions, answer its questions (it re-queues a parked ticket automatically), or just ask it something about the code and get a grounded reply.",
      },
      {
        kind: "improvement",
        text: "The chat assistant now introduces itself as Cosmo — your agentic AI chat assistant — replacing the generic \"AI Chat\" labels.",
      },
    ],
  },
  {
    version: "2.166.0",
    date: "2026-07-10",
    title: "Change an issue's status right from the list",
    highlights: [
      {
        kind: "feature",
        text: "On the Issues list you can now change a ticket's status inline — click its status and pick a new one (To Do → In Progress, etc.) without opening the board. The choices are scoped to that issue's own project, so you only ever see valid statuses, and the change saves instantly. Priority and assignee are click-to-edit here too.",
      },
    ],
  },
  {
    version: "2.165.1",
    date: "2026-07-10",
    title: "Bulk-select checkboxes no longer pop the detail drawer",
    highlights: [
      {
        kind: "fix",
        text: "Ticking an issue's checkbox to bulk-edit now just selects it — it no longer opens the single-item side drawer, so you can check several issues in a row without the drawer interrupting you. Clicking an issue's row or title still opens its details as before.",
      },
    ],
  },
  {
    version: "2.165.0",
    date: "2026-07-10",
    title: "Get notified when autonomous delivery needs you — or ships",
    highlights: [
      {
        kind: "feature",
        text: "Autonomous delivery can now notify you (in-app + push): when a change parks for your review — failed checks, a risky change, a reviewer rejection, or a question — and, optionally, whenever a version ships to production. Toggle each in Settings → Feedback automation.",
      },
    ],
  },
  {
    version: "2.164.5",
    date: "2026-07-10",
    title: "Sub-tasks stay under their parent",
    highlights: [
      {
        kind: "fix",
        text: "Add a sub-task to a task, open the sub-task, then go back to the parent — the sub-task stays listed under the parent instead of vanishing. The parent's sub-item list now reflects what's actually saved every time you open it, so a sub-task that still exists always shows up under the right parent without a manual page refresh.",
      },
    ],
  },
  {
    version: "2.164.4",
    date: "2026-07-10",
    title: "The New issue button reliably creates issues",
    highlights: [
      {
        kind: "fix",
        text: "The \"New issue\" button now creates your item every time. Previously it could leave you filling in the form with no way to submit — or quietly fail after you clicked Create — even though adding a card straight on the Kanban board worked. It no longer waits on the type list to load before letting you create, and a hiccup loading the project's board can't stop the issue from being saved. Works for every item type (task, story, event day, and so on).",
      },
    ],
  },
  {
    version: "2.164.3",
    date: "2026-07-10",
    title: "Feedback status follows delivery",
    highlights: [
      {
        kind: "fix",
        text: "Feedback items now track the work item they became: when the ticket moves to in-progress, review, or done on the board, the feedback's status updates with it — no more shipped requests stuck at \"Planned\". Existing feedback has been brought current.",
      },
    ],
  },
  {
    version: "2.164.2",
    date: "2026-07-10",
    title: "Wide issue details no longer get cut off",
    highlights: [
      {
        kind: "fix",
        text: "When you open an issue's details, content that's wider than the panel — a table, code block, or long link in the description — now scrolls sideways within that block instead of shoving the whole panel off-screen or getting clipped. Everything stays reachable, even on narrow and mobile screens.",
      },
    ],
  },
  {
    version: "2.164.1",
    date: "2026-07-10",
    title: "Dashboard metric cards look right in dark mode",
    highlights: [
      {
        kind: "fix",
        text: "On the project Dashboard, hovering the Overview metric cards (Total, Completed, In Progress, Overdue) now shows a clear highlight in dark mode, matching how it already looked in light mode.",
      },
    ],
  },
  {
    version: "2.164.0",
    date: "2026-07-10",
    title: "Set a default view for everyone on a project",
    highlights: [
      {
        kind: "feature",
        text: "Project managers, owners, and admins can now pick the default tab a project opens to for the whole team. Open the ⋯ menu on any board or view tab and choose \"Set as default for everyone\" — members who haven't chosen their own default will land there when they open the project. Everyone can still set their own personal default (\"Set as my default\"), which always takes priority for them.",
      },
    ],
  },
  {
    version: "2.162.0",
    date: "2026-07-10",
    title: "Your sub-item order now carries over to the Timeline",
    highlights: [
      {
        kind: "improvement",
        text: "When you drag to reorder the sub-items under an epic, story, or task, that order now shows up on the Timeline (Gantt) too — sub-items line up in the sequence you chose instead of by start date. The order is saved and looks the same for everyone on your team. Sub-items you haven't reordered still fall back to start date as before.",
      },
    ],
  },
  {
    version: "2.161.11",
    date: "2026-07-10",
    title: "Your name shows up right away on comments you post",
    highlights: [
      {
        kind: "fix",
        text: "When you commented on an issue, the comment briefly showed \"Unknown\" as the author until the page was reloaded. Your name and avatar now appear immediately on comments you post.",
      },
    ],
  },
  {
    version: "2.161.10",
    date: "2026-07-10",
    title: "Clearer message when a feedback edit can't be saved",
    highlights: [
      {
        kind: "fix",
        text: "If saving an edit to your feature request or bug report is rejected, the feedback board now shows the specific reason (for example, that only the author can edit an item) instead of a generic \"couldn't save\" error, so it's clear what went wrong.",
      },
    ],
  },
  {
    version: "2.161.9",
    date: "2026-07-10",
    title: "Analytics no longer crashes when a section has no data yet",
    highlights: [
      {
        kind: "fix",
        text: "The Analytics page could crash to a blank screen when the Feedback or Project Detail tab loaded a section with missing or not-yet-populated data. Those tabs now fall back to a clean empty state instead of erroring, so the page always renders.",
      },
    ],
  },
  {
    version: "2.161.7",
    date: "2026-07-10",
    title: "Edit a feature request or bug report after you've filed it",
    highlights: [
      {
        kind: "fix",
        text: "You can now edit the title and details of a feature request or bug report you submitted — open it from the feedback board and use the pencil to update or the trash to remove it. Editing your own item no longer needs admin rights, and admins keep control of triage (status changes) without being able to rewrite someone else's words.",
      },
    ],
  },
  {
    version: "2.161.6",
    date: "2026-07-10",
    title: "New RAID log entries start in a real category instead of 'Unclassified'",
    highlights: [
      {
        kind: "improvement",
        text: "Creating an issue from the RAID log now lets you pick its category — Risk, Assumption, Issue, or Dependency — right in the New issue dialog, defaulting to Risk, so a new entry lands in the right column instead of piling up under 'Unclassified'. Reclassifying existing entries by dragging a card between columns (or via the card's 'Categorize' menu) continues to work and persists.",
      },
    ],
  },
  {
    version: "2.161.5",
    date: "2026-07-10",
    title: "Deleting several issues at once is reliable and tells you if anything is left behind",
    highlights: [
      {
        kind: "fix",
        text: "Bulk-deleting issues no longer stops at a dead-end 'Couldn't delete the selected items.' On the Issues list, a delete that spans several projects now removes every item it can and, if one project can't be deleted, tells you how many were left and why instead of failing the whole batch. On boards, a failed delete now shows the real reason rather than a generic error.",
      },
    ],
  },
  {
    version: "2.161.4",
    date: "2026-07-10",
    title: "Assigning a parent no longer jumps you away from the issue you're editing",
    highlights: [
      {
        kind: "fix",
        text: "When you set (or change) an issue's parent from its detail panel, the panel now stays on that issue instead of flipping over to the parent. The parent's sub-item list still picks up the child immediately — the relationship stays in sync both ways, with no refresh.",
      },
    ],
  },
  {
    version: "2.161.3",
    date: "2026-07-10",
    title: "Bulk-tagging respects a 'select all matching' selection across pages",
    highlights: [
      {
        kind: "fix",
        text: "On the Issues list, adding a tag to a cross-page 'Select all N matching' selection now tags every matching issue — not just the ones on the current page. Bulk assign, priority, and delete already spanned the whole selection; tagging now does too.",
      },
    ],
  },
  {
    version: "2.161.2",
    date: "2026-07-10",
    title: "Release Timeline keeps tickets aligned with their bars while scrolling",
    highlights: [
      {
        kind: "fix",
        text: "On the Release Timeline (Gantt), scrolling down now moves the ticket list and the timeline together, so each ticket stays lined up with its bar — the two panes can no longer drift apart, whatever you scroll with.",
      },
    ],
  },
  {
    version: "2.161.1",
    date: "2026-07-10",
    title: "Push notifications enable correctly after you click 'Allow'",
    highlights: [
      {
        kind: "fix",
        text: "Enabling push notifications now works: after you grant the browser permission, the app completes the subscription instead of wrongly reporting that notifications couldn't be enabled.",
      },
    ],
  },
  {
    version: "2.161.0",
    date: "2026-07-09",
    title: "Who reported it, and autonomous delivery goes continuous",
    highlights: [
      {
        kind: "feature",
        text: "Every feedback item now shows who reported it, and that reporter is carried onto the work item it's triaged into — so you can see the source of a request right on the issue.",
      },
      {
        kind: "improvement",
        text: "Autonomous delivery now opens a pull request for every change it makes — auto-merging safe ones and leaving risky ones for review — and links that PR on the ticket, so there's a full trail of what shipped and why.",
      },
    ],
  },
  {
    version: "2.160.5",
    date: "2026-07-09",
    title: "PM Dashboard crash fixed",
    highlights: [
      {
        kind: "fix",
        text: "The project PM Dashboard no longer crashes on load for people outside the UTC timezone — milestone and deliverable dates now show the same calendar day everywhere.",
      },
    ],
  },
  {
    version: "2.160.4",
    date: "2026-07-09",
    title: "Feedback automation checkboxes stick",
    highlights: [
      {
        kind: "fix",
        text: "Autonomous-delivery project selections now survive navigating away and back — the save is reflected in the page immediately instead of briefly reverting to the previous selection.",
      },
    ],
  },
  {
    version: "2.160.3",
    date: "2026-07-08",
    title: "Feedback automation settings unblocked",
    highlights: [
      {
        kind: "fix",
        text: "When every project an automation targeted has left the org, it's now shown as off (instead of on-but-empty) — which was quietly blocking all edits on that settings page, including the other card's checkboxes.",
      },
    ],
  },
  {
    version: "2.160.2",
    date: "2026-07-08",
    title: "Feedback automation settings fixes",
    highlights: [
      {
        kind: "fix",
        text: "Autonomous delivery project checkboxes now save immediately — checking or unchecking a project sticks, instead of quietly reverting.",
      },
      {
        kind: "fix",
        text: "Feedback automation settings no longer get stuck when a project referenced by the config leaves the org (moved or deleted) — the stale reference is dropped automatically instead of blocking every save.",
      },
    ],
  },
  {
    version: "2.160.1",
    date: "2026-07-08",
    title: "Feedback automation, clarified",
    highlights: [
      {
        kind: "improvement",
        text: "The Feedback automation settings now spell out what they do: auto-triage routes this org's feedback into the board(s) you choose (set a default to funnel everything to one board), and autonomous delivery is marked as an owner-level capability.",
      },
    ],
  },
  {
    version: "2.160.0",
    date: "2026-07-08",
    title: "Feedback automation, per project",
    highlights: [
      {
        kind: "feature",
        text: "Auto-triage now delivers feedback into whichever project it's about — pick one or more target projects, plus a default for anything unrouted, in Settings → Feedback automation.",
      },
      {
        kind: "feature",
        text: "Feature requests and bug reports are now tagged with their project as they come in, so each lands in the right backlog instead of one shared inbox.",
      },
    ],
  },
  {
    version: "2.158.0",
    date: "2026-07-07",
    title: "What's new, in-app",
    highlights: [
      {
        kind: "feature",
        text: "This — a \"What's new\" note that pops once per release to catch you up. Reopen it any time from the account menu.",
      },
    ],
  },
  {
    version: "2.157.0",
    date: "2026-07-07",
    title: "Smarter, safer feedback automation",
    highlights: [
      {
        kind: "improvement",
        text: "Auto-triage now runs on your own connected Claude subscription and won't act without one — so tickets it files reflect real AI triage, never a low-signal guess.",
      },
      {
        kind: "feature",
        text: "Opt-in coding agent can draft fixes for triaged tickets as draft pull requests for your review — it never merges or deploys on its own.",
      },
    ],
  },
  {
    version: "2.156.0",
    date: "2026-07-07",
    title: "Feedback → backlog, automatically",
    highlights: [
      {
        kind: "feature",
        text: "New feature requests and bug reports are AI-classified (type, severity, effort, acceptance criteria) and delivered into your target project's backlog — hourly, so nothing sits in the inbox.",
      },
    ],
  },
  {
    version: "2.155.0",
    date: "2026-07-07",
    title: "Epic types & smoother imports",
    highlights: [
      {
        kind: "improvement",
        text: "Classify epics as Business or Enabler with the new Epic Type field (shown only on epics).",
      },
      {
        kind: "fix",
        text: "Importing tickets that reference sprints which don't exist yet now clearly creates those sprints — with an upfront \"N new sprints will be created\" callout.",
      },
    ],
  },
  {
    version: "2.154.0",
    date: "2026-07-07",
    title: "Gantt analysis lenses",
    highlights: [
      {
        kind: "feature",
        text: "Set a baseline and see planned-vs-actual on the Gantt — a ghost track behind each bar with slippage called out in red.",
      },
      {
        kind: "feature",
        text: "New Gantt lenses: Critical path, Baselines, and an Enabler overlay that distinguishes enabler work from business value.",
      },
    ],
  },
  {
    version: "2.153.0",
    date: "2026-07-07",
    title: "OKRs meet the work",
    highlights: [
      {
        kind: "feature",
        text: "Link key results to tickets and auto-roll-up key-result progress from the linked work.",
      },
    ],
  },
  {
    version: "2.152.0",
    date: "2026-07-07",
    title: "Interactive dependency map",
    highlights: [
      {
        kind: "feature",
        text: "See and edit what blocks what on a live dependency map — add and remove links in place.",
      },
    ],
  },
  {
    version: "2.121.0",
    date: "2026-07-03",
    title: "OKR health over time",
    highlights: [
      {
        kind: "feature",
        text: "A stoplight health grid across check-ins plus an \"needs attention\" panel to surface objectives drifting off track.",
      },
    ],
  },
  {
    version: "2.112.0",
    date: "2026-07-01",
    title: "@-mention anything",
    highlights: [
      {
        kind: "feature",
        text: "@-mention any item — tickets, documents, people — across chat, comments, and notes, with \"Mentioned in\" backlinks.",
      },
    ],
  },
];

/** The current running version (inlined from package.json at build time). */
export const CURRENT_VERSION = process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0";

/** Numeric semver compare: >0 if a>b, <0 if a<b, 0 if equal. Non-numeric or
 *  missing parts sort as 0 so a malformed value never throws. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Releases the user hasn't seen. `lastSeen === null` (never acknowledged — a
 * new browser or the rollout of this feature) → the few most-recent releases,
 * to catch them up without dumping the whole history. Otherwise every release
 * strictly newer than `lastSeen`.
 */
export function releasesSince(lastSeen: string | null): Release[] {
  if (!lastSeen) return CHANGELOG.slice(0, 3);
  return CHANGELOG.filter((r) => compareVersions(r.version, lastSeen) > 0);
}

/** Semver descending. Numeric per component — a string compare puts "2.99.0"
 *  above "2.372.0", which would show a months-old release as the newest. */
export function newestFirst(a: Release, b: Release): number {
  const pa = a.version.split(".").map(Number);
  const pb = b.version.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i];
  return 0;
}

/** The ordered view every consumer reads. `CHANGELOG[0]` is the latest release. */
export const CHANGELOG: Release[] = [...RELEASES].sort(newestFirst);
