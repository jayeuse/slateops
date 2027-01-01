# Changelog

This file lists what changed in each release of Slate Operations, in plain words.

- The newest release is at the top.
- A small release uses the sections **Added**, **Changed**, **Fixed** and **Removed**. The first release (1.0.0) is grouped by feature area, because everything in it is new.
- A version number follows [docs/release-process.md](docs/release-process.md).
- Each "History" line shows how a feature grew: the first commit date, then the pull requests that built it, oldest first.
- Each pull request adds one short line under **Unreleased**. A release moves these lines under its version number.

## [Unreleased]

### Added

- Cloud accounts get ten recovery codes when adding their first two-step device, can start a 24-hour email-confirmed lost-device recovery wait, and receive notices for recovery requests and license changes. (#414)
- Right-click an event, an empty day or a post to open its menu, and undo an event that you archived. (#228)
- Right-click a board card to open its menu, on Kanban and Gantt. (#225)
- Right-click a record in OpenView to open its menu and change, filter, copy or delete it. (#223)
- Right-click a sheet row, or use its ... button, to insert a row above or below, copy it, or delete it. (#219)
- Record filters now understand "This week", ranges such as 10 to 50, and "Me" for people. (#214)
- Calendar events can now also show on Kanban and Gantt, and stay the same on all three. (#211)
- Items with a date can sync to the board Calendar and My calendar. (#205)
- A post can be marked Important, and the Posts search also finds an author's name. (#201)
- Preferences is a new page in the account menu. It holds your color mode, text size, shortcuts, start page, and date and time formats, with a preview. (#198)
- Office: department managers can run a rule when a date arrives or on a daily, weekly or monthly schedule, add a calculated field that counts days to or from today, and set a status path that lists the allowed status moves and who may make each one. (#149)
- The Linked records tab shows records in a table, and you can pick several records and link them at once. (#146)
- A workflow can create a record in another department once that department's manager approves it, and organization templates add starter workflows, switched off. (#155)
- Confirmations for new calculated fields, links, checks and rules appear as a notice that fades, not as a card in the page. (#146)
- Adding a check starts from plain choices and a sample record you point at, with an Advanced switch for the full form. (#150)
- Adding a workflow starts from plain choices and a sample record, with the same Advanced switch for the full form. (#151)
- Adding a calculated field starts from plain choices and a sample record you point at, with the same Advanced switch for the full form. (#152)
- Adding a connection starts from three pictures with your module names, and the Automations page now says Calculations, Connections, Checks and Workflows. (#153)
- The Advanced switch is gone from the four builders: each shows one plain view, and the rarer controls sit under "More options". (#154)
- Notices show a bar that counts down how long they stay, and an optional tinted, colored look; Automations confirmations use it. (#146)
- Office: department managers can add rules to a module (when a record is created, edited or changes a field, check conditions, then set a field, create a record, notify people, post in a channel or add a Board card), try them on one record, and see each run. (#148)
- System health gains owner-only Graphs and Logs & details views showing live CPU and memory, running processes, database connections, active jobs, slowest API routes, and recent API requests. (#135)
- A new README with a banner and a screenshot, a contributing guide, and templates for pull requests, bug reports and feature requests. (#127)
- A changelog for Slate Operations, and a rule that each pull request adds one line to it. (#127)

### Changed

- Internal: in the coming cloud service, a person who lost the sign-in device can use a recovery code, or wait 24 hours after an email. Installations at a customer do not change. (#414)
- Internal: in the coming cloud service, administrators can make invite links and approve the people who ask to join. Installations at a customer do not change. (#413)
- Internal: in the coming cloud service, a person can create an account with a code, and an invitation gives the same answer for each address. Installations at a customer only get new words on the page for the first password. (#412)
- Internal: the owner of Slate Operations can make license files on a page of their own computer. Installations at a customer do not change. (#411)
- Internal: in the coming cloud service, the owner can give an organization to another member, and a person can leave an organization. Installations at a customer do not change. (#410)
- Internal: in the coming cloud service, each person can make one own organization, and the server administrator can see all organizations and pause one. Installations at a customer do not change. (#409)
- Internal: in the coming cloud service, a license belongs to an account. The server administrator gives licenses and sets the numbers of each level, and each person sees their own plan. Installations at a customer do not change. (#408)
- Internal: in the coming cloud service, the pages of an organization speak only of that organization, and everyone can read the password and sign-in rules. Installations at a customer do not change. (#407)
- Internal: in the coming cloud service, the server administrator gets their own pages, and each organization sees and changes only its own part of a person. Installations at a customer do not change. (#406)
- Internal: a setting for the coming cloud service keeps its server administrator out of every organization. Installations at a customer do not change. (#405)
- Internal: a plan for a cloud service with many organizations, and the rules for its accounts and permissions. (#404)
- Internal: the system can be set up on one Ubuntu server for a pilot. (#403)
- Internal: the automated database checks run two at a time on each machine, so they finish sooner. (#354)
- Internal: database checks start at once, and one final check reads all their results. (#355)
- Internal: a merged change is not tested a second time when its pull request already tested the same files. (#358)
- Internal: chat speed measurements run only on request, so the normal checks finish sooner. (#359)
- Internal: two sign-in checks share one wait of 45 seconds. (#360)
- Internal: the checks of the sample organizations build each sample once, not five times. (#361)
- Internal: an automated check that waits on a stalled download now starts the download again. (#362)
- Internal: a browser check asks again when GitHub does not find a new build at once. (#364)
- Internal: browser checks no longer save pictures and recordings that nobody opens. (#365)
- Internal: OpenView checks that tested the same thing twice now test it once. (#366)
- Internal: the browser checks of a change finish sooner, because more machines share them evenly. (#367)
- Internal: the browser checks use fewer machines at once, so that none of them waits long for one. (#368)
- Internal: the checks that switch organization wait until the menu stops moving, so a click is never lost. (#369)
- Internal: the automatic checks no longer fail on a machine with a slow connection. (#370)
- Internal: the tests of the monthly audit log tables no longer fail when the database cleans a table at the same moment. (#371)
- Internal: many Views checks now run without a browser, so they finish sooner. (#372)
- Internal: repeated checks of rules and charts are gone, and each rule keeps one clear check. (#373)
- Internal: repeated Sandbox checks are gone, and each behavior keeps one clear check. (#374)
- Internal: repeated checks of files, search and notices are gone, and each behavior keeps one clear check. (#375)
- Internal: long tables of access and sign-in cases now run without a browser. (#376)
- Internal: repeated checks of access, sign-in and profile are gone, and each behavior keeps one clear check. (#377)
- Internal: repeated Boards checks are gone, and each behavior keeps one clear check. (#378)
- Internal: repeated Comms checks are gone, and each behavior keeps one clear check. (#379)
- Internal: tests that checked only the stand-in for the Comms server are gone. (#380)
- Internal: repeated checks of Manage and the looks are gone, and each behavior keeps one clear check. (#381)
- Internal: server tests build the application once per file, so they finish sooner. (#382)
- Internal: repeated server checks are gone, and each behavior keeps one clear check. (#383)
- Internal: server tests share their preparation inside one test, so they finish sooner. (#384)
- Internal: the input rules of Comms are now checked without a database, so the checks finish sooner. (#385)
- Internal: repeated checks of workspace and profile settings are gone, and each rule keeps one clear check. (#386)
- Internal: the input rules of records, worksheets and automations are now checked without a database, so the checks finish sooner. (#387)
- Internal: the input rules of files, backups and charts are now checked without a database, so the checks finish sooner. (#388)
- Internal: the sample data checks share their preparation, so they finish sooner. (#389)
- Internal: the sample control checks start from a prepared state, so they finish sooner. (#390)
- Internal: the installer and workflow checks keep the safety warnings and no longer copy every label. (#391)
- Internal: the rules for automation schedules have their own fast checks. (#392)
- Internal: the automated server checks run in more parallel parts. (#353)
- Internal: the automated database checks start sooner on each change. (#352)
- Internal: the automated browser checks finish in about half the time. (#351)
- Internal: the automated browser checks start sooner on each change. (#350)
- Internal: three automatic server checks now look at the real answer, and one check that proved nothing is gone. (#348)
- Internal: the last browser check that could fail by chance now waits for the notification list to open. (#347)
- Internal: five automatic browser checks wait for the event itself, so they no longer fail by timing. (#346)
- Internal: the automatic checks share their work more evenly, with new test timings. (#343)
- All drop-down boxes are now the same, so a long choice on a phone no longer runs under the arrow. The last two check boxes in Boards match the rest too. (#342)
- Most check boxes and choices in Boards have the same look and focus ring as the rest of the app. (#325)
- A file in a message shows its size in the same words as everywhere else, such as 42 bytes or 1 KB. (#324)
- Internal: the Boards code has one folder for each tab, and one shared folder for the items that the tabs show. (#341)
- Internal: Windows setup checks the data folder with one set of rules in both places, and saving a report checks the setup folder once. (#340)
- Internal: the sample data checks share one way to send a request and one strict and one loose ID check. (#339)
- Internal: the seven sample organizations share one set of building blocks. The sample data did not change. (#338)
- Internal: the local reset and the storage check read the file storage with one shared listing, and the bucket names and upload limits are written once. (#337)
- Internal: the local reset and the sample data tools share one reader of sign-in accounts. (#336)
- Internal: the local reset names its tables once. (#335)
- Internal: the installer engine and the release scripts share four small helpers. (#334)
- Internal: tests compare the installer rules that Windows and Linux must hold twice. (#333)
- Internal: seven tables use one step that moves the focus to the first new row after Load more. (#332)
- Internal: the sign-in code has one cipher, one email check and one photo address. (#331)
- Internal: a file from a board is read and recorded by the same code as every other file. (#330)
- Internal: the server builds the answer to an edit that no longer fits in one shared way. (#329)
- Internal: exports of records, sheets and reports stop at their size limit through one shared writer. (#328)
- Internal: automations, checks and calculated fields share their small steps and limits. (#327)
- Internal: small server rules (locks, search text, digests, clock changes) each have one home. (#326)
- Internal: the addresses of requests and pages are built in one shared way. (#323)
- Internal: the error messages of the Sandbox keep their reference in one shared way. (#322)
- Internal: small screen helpers (ID checks, counts, access level names) each have one home. (#321)
- Internal: automation rules, checks and formulas share the helpers that write their sentences. (#320)
- Internal: screen code that nothing used is gone. (#319)
- Internal: the server tests keep each small helper in one place. (#317)
- Internal: server tests that do not need the start-up of the app skip it, so they run faster. (#318)
- Internal: the screen tests build their list replies in one place. (#316)
- Internal: the screen tests share their small helpers. (#315)
- Internal: the tests set up their license in one place. (#314)
- Internal: tests that run queued jobs now fail when a job does not run. (#313)
- Internal: the server closes a sign-in session through one shared helper. (#312)
- Internal: the server sets its "do not store" headers through two shared helpers. (#311)
- Internal: the Groups, People and Sessions tables share one table shell. (#310)
- Internal: every list checks the page counts from the server with the same shared rules. (#309)
- Internal: a plan to remove the retired trigger feature, so every record rule runs as an automation. (#156)
- Internal: every screen that needs a whole list reads its pages through one shared loop. (#308)
- Internal: every panel finds its scrolling area with one shared search. (#307)
- Internal: the end of a long list (Load more, Try again, Refresh) takes its values from one place. (#306)
- Internal: every screen reads the screen size through one shared hook. (#305)
- Internal: plans for the last four parts of the code cleanup are ready for a decision. (#301)
- Internal: a module's automations now have their own files, apart from the Records screen. (#300)
- Internal: the save and archived views dialogs of the Records screen now have their own file. (#299)
- Internal: the Records screen now updates its list of saved views with one rule. (#298)
- Internal: the plan for shared screen rules is complete, and a plan to split the records screen is ready for a decision. (#297)
- Internal: a board's calendar and My calendar now read record dates with the same code. (#296)
- Internal: links in events and posts now follow one shared safety rule. (#294)
- Internal: the bell and the notifications page now show one shared notification row. (#293)
- Internal: sign-in and the profile page now read the account reply with one format. (#292)
- Internal: exports of records and sheets now go through one shared file check. (#291)
- Internal: views, reports, dashboards and calendars now read field types, filters and records with one shared format. (#290)
- Internal: every screen now uses one list of the field types that can be the title of a record. (#289)
- Internal: every account page now reads the sign-in token and asks for the second step in one way. (#287)
- Internal: every sign-in check now uses one rule for a verified authenticator app. (#286)
- Internal: checks and automations now use one list of the field types that they can compare. (#285)
- Internal: the four sets of department manager rules now share one access check, one lock and one reply to database errors. (#284)
- Internal: views, dashboards, charts, reports and boards now answer a save from an old copy in one shared way. (#283)
- Internal: OpenComms now builds its version tags and refuses old copies in one shared way. (#282)
- Internal: sheets and sheet rows now share one check for a change based on an old copy. (#281)
- Internal: records, calculated fields, checks and rules now share one check for a save based on an old copy. (#280)
- Internal: every permanent delete now checks the on/off switch and reports a refusal in one shared way. (#278)
- Internal: scheduled reports, posts, reminders and Comms jobs now share one set of retry rules. (#277)
- Internal: every background worker now opens its database session through one shared helper. (#276)
- The close button in seven dialogs and panels has the same quiet look as in all other dialogs. (#271)
- Internal: the browser test of a failed OpenComms start no longer fails at random. (#273)
- Internal: Boards keeps the words of its error messages in one place. (#269)
- Internal: the browser tests build the organization reply in one place, complete as the real server sends it. (#249)
- Internal: the browser tests sign people in with the same complete reply as the real server, including the organization. (#250)
- Internal: every browser test starts from the same shared setup. (#251)
- Internal: long lists learn about live changes in one shared way, and Library files load their list only once when the page opens. (#253)
- Internal: pages read their data again after a live change in one shared way. (#254)
- Internal: one shared check tells when a sign-in needs a second step or another network. (#257)
- Internal: a calculated-field test uses the shared fake server, with the data format of the real one. (#248)
- Internal: the calendar tests share one fake server, with the same card rules on the board calendar and My calendar. (#247)
- Internal: backend tests name the person behind each request in one shared place. (#246)
- Internal: a plan for merging repeated code into shared parts, with the first part approved. (#240)
- Internal: the old page buttons are deleted, and a lint rule keeps them out. (#238)
- OpenView record lists, groups, and records widgets load more rows as you scroll. (#237)
- Boards lists and OpenComms search results load more as you scroll, and their page buttons are gone. (#236)
- Access lists, pickers, and Sign-in history load more as you scroll, with no page buttons. (#235)
- Record history, linked records, files, report fields, and rule runs in OpenView now load more as you scroll. (#233)
- Search, Files, Notifications, Import and export, and Sandbox versions now load more as you scroll, with no page buttons. (#231)
- Audit, Jobs, backups, and System health in Manage load more rows as you scroll, with the total always in view. (#230)
- Access › People loads more people as you scroll, instead of showing pages of 10. (#229)
- Files, My sheets and All boards use the same filter row as the other lists, and My sheets shows how many sheets each choice has. (#227)
- The lists in Manage (Audit, Jobs, Backup history and the request log) show their filters on one row, one click away. (#226)
- The Sandbox in Whiteboard and Stockroom now looks as calm as in Slate. (#224)
- People, Groups, Security sessions and Security events have the same filter row as the record lists. (#222)
- OpenComms shows each person's photo in messages, threads, the member list and message search. (#221)
- The Whiteboard and Stockroom looks now use the same sizes, lines and weights as Slate, with their own colors and fonts. (#220)
- Filters on record lists take one or two clicks, with the exact conditions under More options. (#218)
- Each person has the same letters and the same soft color on every page, and the gray silhouettes are gone. (#217)
- Pill buttons slide to the chosen option on every page, show no numbers, and sit under the page header in System health and Audit too. (#215)
- The organization profile stays open at the top of Manage > Organization, and people who cannot edit it see one tidy card. (#212)
- Each announcement has one menu button, and board managers can pin or unpin a post without unpublishing it. (#213)
- OpenComms lists use shorter rows, and message search keeps its filters together. (#210)
- OpenComms threads, members, linked records and person cards are shorter and easier to scan. (#209)
- OpenComms conversations have a shorter header, simpler messages and files, and a message box that grows as you type. (#208)
- Admin tools in OpenComms show the list and its actions side by side on wide screens. (#207)
- OpenComms settings dialogs are smaller, with a side list and a search, and new channel and category dialogs start with the basic fields. (#206)
- OpenComms has a slimmer conversation list with a Find field, one-line Inbox, Threads and Activity rows, and shorter channel menus. (#204)
- Kanban and Gantt now hold their own items, can sync an item to the other view, and work without stages. (#203)
- Module lists have one filter row: a pinned filter, clear "and" and "or" words, and a Filter menu. A person filter can hold several people. (#202)
- Board posts are an announcement wall: the newest or pinned post leads, three recent posts sit beside it, and older posts are headlines that open in place. (#201)
- OpenComms uses the same slim buttons, menus and checkboxes as the rest of the app, and its composer icons are full size again. (#200)
- The Records, Reports, Sheets and Automations tabs stay in one place under the module name on every tab. (#199)
- Your profile shows your details, the departments you can open and your groups. Another person's profile shows the departments you share and a Message button. (#198)
- Sign-in history is a table of fixed height with Newer and Older buttons, so Account settings no longer grows. (#198)
- Records are shown as Table or Grid. The Gallery layout is gone, because it looked almost the same as Grid; saved Gallery views open as Grid. (#197)
- Internal: a frontend test names the exact button it looks for, so it no longer passes only on a second try. (#194)
- Internal: a finished frontend plan is shorter, and a test keeps the words of hand-built tabs and filters still. (#193)
- Internal: the instructions for coding agents are much shorter and keep only the rules that matter for this project. (#191)
- Internal: the Sandbox canvas code now lives in the Sandbox folder. (#187)
- Internal: the list toolbar and row button that several pages use now live in the shared folder. (#186)
- Internal: pages no longer set the height of a button or a field by hand, and a lint rule keeps it that way. (#184)
- Buttons and fields have one height on every page: 44px on phones and tablets, 32px on desktops. This includes Comms, Platform, the sign-in pages and the buttons of a notice. (#183)
- A check or a workflow that you close right after you reload it no longer asks to discard changes, and the column names in Activity and Jobs keep the line under them while you scroll. (#182)
- An error code shows only when something failed. A refusal or a conflict no longer shows one, and failures in the check and workflow editors and in sheets now do. (#181)
- The column names of the Activity list in Manage stay in view while you scroll, and the lists in Access and Manage share one table. (#180)
- Every menu row has the same height: 44px on phones and tablets, 32px on desktops. (#179)
- The Reference filter in Audit and Security events is now called Error code, the same words a failure shows. (#178)
- More failed actions show an error code, for example deleting a workflow, sharing a sheet and linking records. (#177)
- A failed action shows one small error code under its message. Select it to copy it for your administrator. (#176)
- Internal: Account settings and Organization settings share their rows and their save footer, and lint keeps one owner for field errors. (#174)
- An error under a field looks the same on every page: small red text with an icon. (#173)
- The same "Try again" message for something that does not load is now also in Office, Comms, files, notifications and the Sandbox. (#172)
- When something does not load, the message looks the same in Access, Manage, Boards, Settings and Profile, and its button always says "Try again". (#171)
- Internal: the page fields of every list, and the filters in web addresses, use one shared definition. (#169)
- Internal: every file download, and every warning before a tab closes, uses one shared piece of code. (#168)
- Every simple confirmation uses the shared modal, with the same small buttons on desktop. (#167)
- Confirmations in Boards, Access, Manage and OpenComms share one modal, so they look and act the same. (#165)
- Internal: unused code is gone, and a plan gives each repeated screen pattern one shared part. (#164)
- Confirmation messages are easier to read: each has a close button, a short title, the name of the item that changes, and Cancel before the action on the right. (#163)
- Loading screens now show the real layout of each page with placeholders only where data will appear, in every look and in light and dark. (#161)
- Dark mode has clearer layers (wells sit lower, panels match the page's cards), depth and corners are more consistent across all four looks, spacing follows a 4px grid, and the backdrop behind a dialog or side panel always darkens the page. (#160)
- Internal: the Google Docs sync writes each Doc through the Docs API, so large Docs finish in seconds instead of timing out. (#159)
- Internal: each push to `main` now refreshes a set of Google Docs with the latest code map, docs and contracts, so a linked Gemini notebook stays current. (#158)
- Organization settings show every group side by side on a usual desktop screen, without scrolling, and the preview draws the chosen look. (#145)
- The security policy now covers the Windows setup program and the installation it makes. (#127)
- Internal: shorter agent instructions, a documentation index, and finished specs and plans cut down to their contract (about 275,000 fewer words). (#127)
- Internal: the architecture docs and the README now describe the shipped Windows setup program (its own WSL2 image with Docker Engine) and what its acceptance covers. (#127)
- Internal: dependency and tooling updates across the app, its tests and the release pipeline. (#137)
- Internal: the weekly mutation check runs again; a module with no baseline records a proposal instead of failing the run. (#139)
- Internal: a plan for department automations (calculated fields, checks on save, and rules) that will replace record triggers. (#146)
- Department managers can add calculated fields (take-home pay, a budget that falls as paylists are added), link records inside their department, and set guards that refuse or warn on a save. Triggers are retiring: new ones can no longer be created. (#147)
- Internal: a manual mutation run can name the modules to check. (#140)
- Internal: mutation tests cover six core modules; 342 of 549 mutants are killed and every remaining survivor is equivalent. (#141)
- Internal: mutation baselines now cover 19 of 300 modules, and the stale views baseline is refreshed against current main. (#142)
- Internal: the frontend development toolchain uses a patched dependency release. (#143)
- Internal: a second frontend development dependency uses a patched release. (#144)
- Internal: the installer report shows how long each install and update step takes, and a release file that grows too large stops the release. (#393)
- Setup tries a download again when the internet connection drops, gives a slow connection more time, and says why a download failed. (#394)
- Slate Operations starts sooner after an install, an update or a restart, because setup sees each part as soon as it is ready. (#396)
- The setup file is smaller, and setup leaves no unpacked system files behind on the PC. (#397)
- Updates no longer fill the disk: the PC keeps only the current release and the one before it. (#398)
- The setup file is about 370 MB smaller: setup downloads a Windows component only on a PC that needs it. (#399)
- The setup file is about 35 MB smaller again, because the server and web parts are packed better. (#400)
- Internal: the build of the Linux part removes an index file that made the release check stop. (#402)

### Removed

- Internal: two unused parts of Boards are gone, and the live screens have their tests. (#295)
- The Triplicate look is gone; organizations that used it now have the Slate look. (#216)
- The old record trigger feature is gone: every record rule is now a workflow, and the Sandbox keeps Build and History only. (#157)

### Fixed

- Cloud server monitoring now loads cleanly with the account-emails worker, reloading mid-two-step setup no longer blocks setup, the landing page links to registration when open, and duplicate link or settings clicks no longer create duplicate entries. (#415)
- The license notice no longer touches the title of Account settings and Preferences. (#410)
- The access of an organization owner has no end date. (#406)
- An installation that stopped right after its first backup can now continue. (#403)
- A data reset waits a moment for busy tables, so it no longer stops halfway. (#349)
- In Comms, a channel that you opened no longer stays unread when you leave it quickly. (#345)
- In the Sandbox, text that you type in a field's settings now stays when a save ends. (#344)
- A dashboard that refreshes on a timer now opens when a widget filters by a text with a `|` in it. (#319)
- On a phone, "+ Filter" in Jobs and in the Live usage request log no longer offers the filter that is already open. (#304)
- When your browser does not allow copying, "Copy link" on boards and in Comms, and the snapshot ID of a backup, now say so instead of doing nothing. (#303)
- The Comms admin tools and the Sandbox history show times in your workspace time zone, and number widgets use your workspace number format. (#302)
- A search that you cleared no longer appears in the next saved view when the default view changes at the same moment. (#302)
- A person whose display name is only spaces now shows with the username. (#288)
- The name and password fields look the same in every "Delete forever" form. (#279)
- The Sandbox question "Discard draft changes?" looks and works like every other confirmation, and screen readers announce it as one. (#275)
- When an invitation email is not set up or cannot be sent, the invite form says so, instead of a general refusal. (#274)
- The Sandbox refuses a date and time on a day that does not exist, such as February 31, as soon as you enter it. (#272)
- When something does not load, more places in Boards, OpenComms and linked records show a clear error block with its error code and a Try again button. (#270)
- A thread in OpenComms has the same title in the header list as in the sidebar. (#268)
- The author of a post and the managers of its board keep its notification after the post expires. (#267)
- A required text of only spaces is refused everywhere, and the Sandbox refuses a web address that Publish would refuse. (#266)
- Password boxes count characters as the server does, and a temporary password that is too long is refused before you send it. (#265)
- Select boxes no longer make an iPhone zoom in, and a select box with an error has a red border in every look. (#264)
- A report link that hits a server problem now says so and lets you try again, instead of saying that the report is gone. (#263)
- A person who is invited to your organization and already works in another one can be added to a group before they accept. (#262)
- Charts and reports can filter, measure and group by calculated fields, with the right conditions and choices. (#261)
- Sheets can compute with calculated numbers of a linked record, and show and export its calculated choices by name. (#260)
- Record filters, search and "Is empty" now work on calculated fields, also when the field shows a choice from a linked record. (#259)
- When the license has ended, a department manager who changes a group now reads that Slate Operations is read-only, instead of being told to check their access. (#258)
- When a board calendar is busy for a moment, it keeps its events and says that the refresh failed, instead of asking you to check your access. (#256)
- After Load more in OpenView, the keyboard stays where you moved it, and the list of records to link moves on to its first new record. (#255)
- Board activity, the audit log and Library file lists now name only people who are still active members of the organization. (#252)
- A board change that fails for an unknown reason always shows a plain message. (#245)
- The notice that a person accepted an invitation now follows only their membership in that organization. (#244)
- Setup logs and support reports on Windows hide passwords, keys and personal data by the same rules as the server. (#243)
- Changing a report schedule now checks your sign-in and your access again right before it saves. (#242)
- Exported spreadsheets keep unusual text as plain text everywhere: audit log, records, reports, sheets, messages and dashboard widgets. (#241)
- Record tables in OpenView fill the whole width of the page again, Load more in OpenComms search keeps the keyboard focus, and the Notifications list no longer jumps on an update. (#239)
- "Schedule a copy" in OpenComms opens with the text of the message again. (#207)
- On a tablet or a small window, a module's title no longer covers the view menu beside it. (#204)
- The header of the records table and of the Access tables stays on top of the rows while you scroll. (#196)
- Manage > Organization no longer causes a page error while its preview loads. (#196)
- Account settings shows your profile again, so you can change your name, job title, phone, bio, photo and email. (#195)
- Tabs and filters stay still when you choose another one; only the highlight slides. (#190)
- The Gantt of a board with no stages points to the Kanban instead of showing the Kanban's setup. (#190)
- Report filters use number and date inputs, a shared calendar stays visible when the server is busy, closing the tab during an organization save asks first, and Enter confirms closing a module. (#170)
- An older setup file no longer changes a newer installation, and setup checks first that the Windows drive has space to unpack its files. (#395)

## [1.0.1] - 2026-11-25

This is the first published release. It is the same product as 1.0.0. The 1.0.0 release build stopped before it published (see 1.0.0 below), so 1.0.1 is the first version that customers can install.

### Fixed

- The release check that installs and then updates a test copy of Slate Operations now works on a stable version. Before, it made its two test versions only from a test (rc) number, so the 1.0.0 build stopped at this check. A stable build X.Y.Z now tests an update to X.Y.(Z+1)-rc.1 and rc.2. This change is in the release pipeline only. The setup program and the app have no change. (#125)

## [1.0.0] - 2026-11-25 (tagged, not published)

The first complete release of Slate Operations: one system that an organization designs for itself, installed on one Windows PC in its office.

Note: the tag `v1.0.0` exists, but its release build stopped at the install check, so no 1.0.0 setup program was published. Version 1.0.1 contains all of the items below. (#124)

### Install and run on a Windows server PC

- **One setup program.** `SlateOpsSetup-<version>.exe` installs everything on one Windows 11 Pro, Enterprise or Education PC (22H2 or later). A Linux part (WSL2) inside Windows runs the database, the sign-in service, file storage, the app and the web server. Phones and other PCs on the office network open the app in a browser.
- **Setup wizard.** The wizard checks the PC, shows the license agreement, restarts the PC once if Windows needs it, and asks for the data folder, the organization name, the first administrator and the backup drive. At the end it shows a recovery key one time, to print or save.
- **Trusted local address.** The app runs over HTTPS with a local certificate. A "Trust this device" page helps people connect phones and other PCs. The PC answers to a `.local` name on the office network.
- **Slate Operations settings program** on the server PC: set up email, change the backup drive, make a new recovery key, restore the latest backup, reset the administrator password, stop and start Slate Operations, start it with Windows, repair, and save a report.
- **Updates.** Run a newer setup program to update. Setup makes a backup first, and goes back to the old version by itself if the update fails. The app checks for a new stable release about every 6 hours and shows it in Manage.
- **Uninstall** from Windows Settings, with "Keep my data" or "Delete everything". Backups stay unless you also choose to delete them.
- **Signed releases.** Each release has checksums, a signed manifest and signed container images, which you can check with cosign and the GitHub CLI.
- History: production runs as one app server with no separate web process (#13, 2026-09-20); self-hosted database, sign-in and file storage (#21, 2026-09-27); Windows boot test kit (#113); Windows installer, setup wizard and settings program (#115, 2026-11-23); one-button restore (#121); Stop, Start and Start with Windows (#122).

### Editions and license files

- Every installation starts as **Desk**, the free edition. A license file unlocks **Office** or **Headquarters**. The check works with no internet connection.
- Desk limits: 2 people, no guests, 2 published departments, 3 modules in a department, 1,000 records in a module, 10 sheets, 1,000 rows in a sheet.
- Office and Headquarters add OpenComms, department dashboards, reports, automations (triggers), the Gantt view and the audit viewer, and raise or remove the limits.
- At a limit, the app blocks only the action that adds a new item. It deletes nothing.
- A license that ends goes through grace (14 days) and warning (30 days) banners, then the installation runs as Desk. Nothing is deleted. A new license file brings the edition back.
- The installation owner imports the license file in **Manage → Updates & licensing**.
- History: Elastic License 2.0 (#113); editions, license file, limits and the licensing page (#123, 2026-11-25).

### Sandbox: design your organization

- Administrators design the organization in a **draft**: departments, modules (the tables of a department), fields and links between modules. People do not see the draft until it is published.
- Four sections: **Build** (lay out departments, modules and fields on a canvas), **Triggers**, **Test** and **History**.
- Field types: text, long text, number, whole number, date, date and time, checkbox, choice list, user, email and web link. Modules can link to other modules, also in other departments.
- **Triggers** change a field on a record when something happens. **Test** tries the design and its triggers with values that you type; a test never makes real records.
- **Checkpoints** save a named copy of the draft. **History** compares two versions and restores one into the draft.
- **Review & Publish** shows the list of changes and asks for the administrator password before the change goes live.
- A newly published department gets its working parts in the same publish: three access groups (managers, members, viewers), an empty dashboard, its board, and an OpenComms channel. The review lists them first.
- Close, reopen and permanently delete departments, modules and fields.
- The draft saves as you work, through a save queue that keeps your changes in order.
- History: dynamic tables and links (first commits 2026-08-19 to 2026-08-30); first Sandbox page (2026-09-08); #8, #14 (designs that save and run), #17, #24 (schema redesign), #25 (close, reopen, delete), #29 (links between departments), #54, #61, #100 (department setup, Triggers and Test redesign), #101 (save queue), #102, #103.

### OpenView: records, saved views, dashboards and reports

- Each department has its own pages in the sidebar: **Dashboard**, **Announcements** and one page for each module.
- A module page has three tabs: **Records**, **Reports** and **Sheets**.
- **Records:** search, sort, filter, and show the list as a table, grid or gallery. Choose the columns. People with Manage save views that all readers of the module can use.
- **Record panel:** Details, Linked records, Files, History and Sheets tabs. Move to the next or previous record without closing the panel. Copy a link to a record.
- Add, change and delete records. "Create and add another" keeps the form open. The app warns you when someone else changed a record while you edited it.
- Change one choice-list or checkbox field on many records at the same time.
- A deleted record can be brought back with **Undo**, or later with the "deleted" filter. Only an administrator deletes a record forever.
- **Export** up to 10,000 records to CSV or Excel.
- **Department dashboards** show charts and numbers from the department's records. People with Manage change the layout and add widgets.
- **Reports** are saved lists of records. Make a copy now or on a schedule; each copy keeps the rows as they were. Print a copy or download it as CSV.
- History: record lists with paging and filters (first commit 2026-08-19); saved views and export (#2); #9, #15, #23, #24, #32 (record attachments), #34 (charts, dashboard widgets, batch change, export), #53, #68 (department pages), #107, #108, #109, #110.

### Sheets

- A **sheet** is your own table on a record or on a module, for notes, checklists, costs or plans. A sheet never changes the record.
- Start from a blank sheet, a template file (.json) or a data file (CSV or Excel). You check the rows of a data file before they are added.
- Column types: text, long text, number, whole number, checkbox, date, date and time, choice list, user, email, web link, link to records, lookup, from another sheet, and computed.
- Share a sheet with people or groups at **View** or **Edit**. A guest gets View only. A share gives no access to the record.
- Import, export (CSV, Excel, columns-only template), make a copy, rename, see sheet history, delete and restore.
- **My sheets** in the sidebar lists the sheets you own and the sheets shared with you.
- History: #117 (2026-11-24).

### Boards: the team space

- A **Company** board for the whole organization, one board for each department (**Announcements**), and project boards that administrators create.
- Each board has four tabs: **Posts**, **Calendar**, **Kanban** and **Gantt**.
- **Posts:** write, attach files and links, save as draft, schedule, pin, edit (with earlier revisions shown) and archive.
- **Calendar:** month and week views, all-day and repeating events, location, details and reminders. **My calendar** puts the events of all your boards in one calendar.
- **Kanban:** cards move through stages by drag and drop or by keyboard. A card can be a task or a record. Cards have details, files, linked records and activity.
- **Gantt:** cards with dates on a time line. Drag a bar or use the keyboard to change dates.
- History: #10 (2026-09-16), #15, #31 (attachments), #53, #69 (team space relayout), #96.

### OpenComms: team messages

- Channels for the whole organization or for one department, direct messages, and group messages.
- Mentions, files and records in messages, scheduled send, replies, threads, reactions, pins, edits with edit history, and delete.
- A message counts as sent only after the server accepts it. A message that fails shows **Not sent** and a **Retry** button, and your text stays in the box.
- Live delivery, presence and typing signs. Message text never goes through the live channel.
- Inbox, Activity, Threads, Starred, Browse channels and "Records you follow". Search inside a conversation. Notifications per conversation: All, Mentions or Mute.
- Administrators cannot read direct or group messages that they are not part of. An export of these messages needs the administrator's password and a reason, and the audit records it. People can report a message to the moderators.
- History: #56 (2026-10-22), #63, #65, #97 (counts and search).

### Access: people, groups and security

- Three roles: **Administrator**, **Member** and **Guest**. Groups give each department **Read**, **Write** or **Manage**. No access means the department is hidden.
- A guest can only read, for 1 to 365 days, and has a sponsor.
- Invite by email, or copy a one-time link that works for 24 hours. Resend, revoke, disable, enable, delete, restore, or set a temporary password.
- Department managers change the members of their department's groups.
- **Security:** an account policy (session timeout, password rules, allowed network addresses), two-step verification with an authenticator app, active sessions with sign-out, and sign-in history (kept 365 days by default).
- History: sign-in and access checks (first commits 2026-08-31 to 2026-09-07); #12 (sessions and invitations), #15, #21 (self-hosted sign-in), #24, #25 (security policy and two-step verification), #52, #60, #88, #99, #109 (one-step Add access).

### Manage: run the installation

- **Organization:** name, region, look and the organization profile.
- **System health:** says whether Slate Operations works now and shows the status of each part, with a history. **Download support file** makes a file for support that holds no records and no personal data.
- **Error references:** a failed action shows an eight-character reference to give to the administrator.
- **Email:** check the status and set up or change the email account.
- **Backup:** status, history, schedule (daily or weekly, kept 7, 30 or 90 days), back up now, and an encrypted copy to download.
- **Audit:** who changed what and when. Audit records are sealed so that a change to old records shows. Old records are kept in monthly parts and removed on a schedule.
- **Jobs** (background tasks) and **Updates & licensing**.
- Only the installation owner manages backups, updates and the license file.
- History: organization settings (#2); #25, #34 (job list), #62 (Manage relayout), #81, #87 and #88 (error references, System health, personal history), #89, #91 (member audit page), #94, #95, #96 (audit seals), #99.

### Backups and restore

- A backup runs every night at 2:00 to the drive that you choose, and each one is checked. Backups are encrypted; the recovery key opens them if the PC is lost.
- After a failed backup, Slate Operations tries to start again by itself, up to 3 times. The settings program tells you when the backup drive is missing.
- **Restore the latest backup** with one button in the settings program. If the restore stops early, it puts the old data back.
- History: encrypted backup foundation (#12); backup runner and retention (#25); backup drive and recovery key in setup (#115); one-button restore (#121).

### Everyday use

- Sidebar with Departments, Tools, My sheets, OpenComms and your profile. A slim layout that also works on a phone.
- **Search** across records, people, posts, events, messages and files that you can read (Ctrl+K or Command+K).
- **Notifications** bell for mentions and reminders.
- **Help panel** on every page with a short guide, keyboard shortcuts and your administrator's contact.
- **Account settings:** photo, name, job title, sign-in email, password, two-step verification, sessions, color mode, motion, shortcuts, start page, timezone and date formats. A **Profile** view shows a person's details.
- **Files** page for department documents, and an **Import & export** page for administrators. Files are private and the app checks access on each download.
- A band under the top bar tells you when the app cannot reach its server, and it tries again by itself.
- Signed-out pages (sign in, password reset, invitation) use the same look, with a plain sign-in error and a new home page.
- A calm light mode, short motion only on the item you act on, and instant page changes with loading placeholders.
- History: first UI (2026-08-21); major UI overhaul (2026-09-09); #7, #16, #19, #22, #23 (instant navigation), #25 (search, import and export), #32 (department files), #50, #67 (Profile and Account settings), #108, #109, #110, #111, #112.

### Customer documents

- A quick start, an administrator guide, a user guide, a getting-help page, an editions and license page, and a data and privacy statement, in `docs/customer/`.
- History: #120.

### Changed

- The product name changed from OpenSlate to **Slate Operations** (short form: Slate Ops). (#84, #85)
- The software license is the Elastic License 2.0. (#113)

### Removed

- The file virus scan. Files are checked for type and access only. (#31)

### Behind the scenes

These items have no new screen, but they make the system faster, safer or more stable.

- **Organizations:** the system can hold more than one organization and keeps their data apart. Every edition allows 1 organization. (#52)
- **Database:** stronger data rules, faster lists (capped totals and paging), one access check per transaction, tuned server settings, and sign-in events kept in the app's own audit. (#18, #53, #81, #91, #94, #95, #96, #97, #98, #99)
- **Stability:** fixes for lost updates and deadlocks when many people work at the same time, found with large sample organizations. (#30, #64, #70, #71, #73)
- **Security work:** a security policy, dependency updates, secret scanning and pinned build actions. (#39, #40, #44, #47, #51, #57, and the dependency pull requests)
- **Tests and CI:** coverage gates, a faster and more stable CI (under 8 minutes), and root-cause fixes for unstable tests. (#6, #26, #34, #35, #72, #92, #93)
- **Sample organizations:** seven sample packs (for example a harbor business, a school and a clinic) for demos and testing. (#25, #70, #71, #73)
- **Cleanup:** dead code, unused packages, old migration chains and unused automation removed. (#32, #104, #105, #106)

[1.0.1]: https://github.com/jayeuse/slateops/releases/tag/v1.0.1
[1.0.0]: https://github.com/jayeuse/slateops/tree/v1.0.0
