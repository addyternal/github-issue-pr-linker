# GitHub PR Issue Linker

A Manifest V3 Chrome extension based on `link pr in github.js`. It scans open and/or merged pull requests, finds issue numbers in closing keywords (`closes`, `fixes`, `resolves`, and their variants) or titles such as `feat(#318): …`, and links matching issues through GitHub's Linked issues sidebar.

## Install

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode**.
3. Choose **Load unpacked** and select this folder.
4. Sign in to GitHub and open any tab.
5. Open any page inside a GitHub repository, open the extension, then select **Run linker**. The owner and repository are detected from the tab. You can also enter them manually from another page.

The active tab is used for the run and will navigate through GitHub list and pull request pages. Keep it open until the run completes. Use **Dry run** to preview the links first.

## Options

- **Owner / Repository**: Detected from any page within the current GitHub repository, or entered manually. There is no default repository, and these two fields are not saved between popup sessions.
- **Open / Merged**: PR states to include. Closed, unmerged PRs are excluded.
- **Merged since**: When Merged is selected, optionally scan from Today, Yesterday, This Week, Last Week, This Month, Last Month, or a custom start date through the current time. Leave it on All dates to scan every merged PR.
- **Per-repository preferences**: PR states, merged start date, dry-run mode, and timing options are remembered separately for each owner/repository pair.
- **Dry run**: Report links without changing GitHub.
- **Page timeout**: Maximum time allowed for each navigation.
- **UI timeout**: Maximum time to wait for GitHub's linked issues controls.
- **Typing delay**: Delay per character when searching issue numbers.
- **Result delay**: Wait for GitHub search results after typing.

Any PR that already has one or more linked issues is skipped completely. The finished view shows totals and a collapsed table containing only the pull requests the extension actually updated. Progress and results remain available when the popup is reopened.

Every completed, stopped, or failed run is saved locally in **Run history**, including its repository, filters, totals, and per-PR results.
