# Instructions
Create a Home Assistant App to view my daily briefings from Google Drive and play an .mp3 file with id3 chapters. When I refer to "json file" or "today" I mean the YYYY-MM-DD-Daily-Brief.json file or what's stored in the database, if I refer to the "mp3 file" I'm referring to the YYYY-MM-DD-Daily-Brief.mp3 file. The example .mp3 and .json are in X:\Dev\daily-brief-ha\files and labeled as 2026-12-14-Daily-Brief.mp3 and 2026-12-14-Daily-Brief.json

# Functionality
- Every morning at a scheduled time, pull a YYYY-MM-DD-Daily-Brief.json and YYYY-MM-DD-Daily-Brief.mp3 with id3 chapters from my Google Drive in the "/AI/Daily Brief" folder of my Google Drive. Store it locally on Home Assistant in a "daily-brief" folder, then use the .json to display information and play the .mp3. I am going to upload this to my github account, create a Readme.md file with instructions on how to install the app. Store data from the json file in a local database that runs on Home Assistant, is quick but isn't too bloated. It needs to run on low spec systems.
- Audio Player: The .mp3 file has idc chapters, please acknowledge this in the .mp3 player to easily skip between "chapters" or "items", the "Name" should be encoded on each.
- It will try to download the json and mp3 every day at the time specified in the settings, if both of the files do not exist, it will retry a number of time based on the number set in the settings. It will wait a number of minutes before each retry based on the number set in the "Retries Timeout" option in the settings.

# Design
- Use Google's Material You design language, add a dark and light mode toggle with dark mode being the default. If possible, use Home Assistant's accent colors as the accent colors for buttons are other options in the app.
- An audio player should be embeded at the bottom, a Play button to the left with the seekbar to the right. In small text the "item" "name" should be scrolling above the seekbar and play button. An up arrow should be on the right.
    - Selecting the up arrow display options makes the player taller, retaining the play button, seekbar and item name, but below add buttons to: go back a chapter ⏮, skip 10s backwards «, skip 10s forward », skip to next chapter ⏭.
    - If possible, when selecting "Play" from Today, display the entire seekbar with breaks showing each chapter. When playing from an item, only show the seekbar for the chapter/item, but reset the seekbar to the beginning of the next chapter when the next chapter starts playing.
- The layout should be listed by date, on desktop it's a left hand column, on mobile it's just a list of dates. Sorted today to the oldest. The first option should be labeled "Today", the second option should be "⚙ Settings", the rest should show "December 15, 2026" format converted from the "YYYY-MM-DD" format of the date field in the json file.
- Selecting a date repopulates the column of dates with a list of the item "name" from today. 
    - The first option should be a "‹ Back" option that relists the dates.
    - The second option should be "☀ Today", which I will describe further below.
    - Next are all of the items from today.
- Today: Selecting this is a briefing for the day. On desktop is should show to the right in a large screen, on mobile it should take over the screen with a "‹ Back" button at the top that navigates back to the list of "items"
    - Show the "date" option from today formatted "December 15, 2026"
    - Show a large "Play ►" button to start playing the days YYYY-MM-DD-Daily-Brief.mp3 (which can also Pause) - This should play the mp3 for the day associated with the selection. If there is no .mp3 available, it should say "Download" and it will redownload the mp3 file.
    - Show "today_forecast" then "week_outlook" from today.
    - Show "calendar_events" from today.
    - Show pill boxes of "category" from "items" { "category" } from today. More info on the "category" page section of this md file.
    - Show pill boxes of "tags" from "items" { "tags" } from today .More info on the "tags" page section of this md file.
- Items: On desktop is should show to the right in a large screen, on mobile it should take over the screen with a "‹ Back" button at the top that navigates back to the list of "items"
    - Each item should show the "name"
    - Then a "Play ►" (which can also Pause), playing should start at the "start_ms" listed at items { "start_ms" } and continue to play past "end_ms" of the mp3 file.
    - To the right of the play button show "start_ms" subjected from "end_ms" converted to "mm:ss" stating "Duration: mm:ss"
    - Then below that horizontally scrolling pill boxes of the "category" then horizontally scrolling pill boxes of the "tags", selecting each should show all of the match options for category or tags for the same day. More info on the "category" and "tags" page section of this md file.
    - Then show the "summary" text for the item.
    - Then show the "sources" of the items with the ability to tap on the links and open them to view in a web browser.
    - Then show a button the says "Show Transcript" that shows the text from the "transcript" when tapped, or tapped again to hide.

# Settings
- Include all the required settings to connect to Google Drive.
    - Including where the .json and .mp3 files will be stored.
- Include a time picker to schedule when to look for the json and mp3 file. Defaulted to 6:30 AM.
- Include a "Number of retries" option with how many times it will check for the json and mp3 file before giving up. Slider between 0 and 10, default 5.
- Include a "Retries Timeout" option for how long inbetween trying to download the json and mp3 before it will try again. Slider between 1 and 30, default 5.
- Include an option for how many mp3 files to keep. 1, 5, 10, 30, 60, 120, 365, All.