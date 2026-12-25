# CLIPPEO

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Delegated: local Node.js service and a Chrome extension, chosen for a small first prototype that runs beside OBS.

## Users

The owner operates the first installation on their computer and manages clips for multiple Kick creators. Clippers may later receive assigned clips.

## Product Purpose

Capture moments from creators' live streams into local MP4 files and keep them organized by creator.

## Operating Context

OBS Studio runs on the owner's computer. The owner opens Kick streams in Chrome. OBS must capture the browser window and have Replay Buffer configured to save MP4 files.

## Capabilities and Constraints

- Multiple creator profiles, with RDJavi as an initial example rather than a special case.
- A browser signal can select the active creator and start OBS Replay Buffer.
- A clip action saves the current replay to a local file and records its creator and timestamp.
- Optional automatic detection scores replay segments using relative audio peaks and scene changes, then retains promising clips without an API or heavyweight model.
- One OBS output captures one active stream at a time in this first version.
- Kick native clip creation is outside the product flow.
- Semantic highlight detection and team delivery remain open decisions.

## Brand Commitments

The product name is CLIPPEO. Interface language is Spanish.

## Product Principles

- Keep capture actions immediate and visible.
- Preserve the link between each video and its creator.
- Avoid making a clipper manage multiple Kick accounts just to produce local files.
