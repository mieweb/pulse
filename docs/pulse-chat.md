# Pulse Chat

**Show me.** A developer records a minute of video for a pull request. A teammate pauses at
0:12, circles a detail, holds the mic and says four words.

> Watch these two clips.

That’s the whole reply.

The next person sees the picture hold, hears the explanation and watches the demo continue
from the same frame. Nobody had to download the video, open another app, render a new copy,
upload it and type “skip to twelve seconds.”

That’s the ambition for **Pulse Chat**. Give people the ease of replying and forwarding in
Teams or Slack, the pleasure of watching a video feed like Instagram’s, and a camera as close
at hand as the keyboard. A reaction can be a tap. A whole Pulse can be one beat, whether
that’s a screen recording, a few seconds of you talking or a still with your voice over it.

This story describes how [five independent projects](#five-independent-parts) could work
together. See [what works today](#what-works-today) for the starting point.

## Composing and distributing

The developer is showing how to restore a deleted clip without undoing two good takes recorded
after it. Those are the two clips the teammate wants everyone to watch.

**Composing.** The developer captures the screen with Pulse Desktop and records a close-up
with Pulse Camera. A colleague helps trim the demo. They can work on their own devices,
offline and together, sharing the editable project and the raw footage directly. A small
group of collaborators may need the outtakes, the material outside the trims and the history
of deleted beats. They can also use their organization’s PulseVault to store and exchange
the `.pulse` project and its media.

**Distributing.** The developer publishes the finished `.mp4` and posts it in the engineering
room alongside the pull request. Teammates can watch, react and reply at a frame. The working
project stays with the editors. An invitation to edit it is a separate decision.

The developer can keep editing the project tomorrow. Today’s publication stays exactly as
everyone saw it.

## Eight seconds from the product manager

The product manager sees the demo in her SuperChat feed. She opens the engineering thread,
likes the reaction and taps **Forward** on the demo. She borrows the teammate’s opening line
and records an introduction of her own.

> Watch these two clips. I’m going to bring back a deleted shot. See how both new takes stay put?

She picks the product managers’ room and sends. Her new MP4 contains eight seconds of video.
The audience watches a minute and eight seconds.

She chose to **include the demo by reference**. An ordered sequence in the front matter of
her MP4 tells the Pulse player to play her beat, then the developer’s exact publication. As
soon as her introduction starts, the player can fetch the next MP4. The viewer gets one
playhead and a continuous presentation, with captions following the picture.

The chief product officer forwards her Pulse unchanged to the executive team. That creates
a conversation in another room and reuses the same media. The CEO adds a five-second
introduction and shares it company-wide.

| What the viewer sees                              | What the author uploaded | What plays in Pulse |
| ------------------------------------------------- | ------------------------ | ------------------- |
| Developer’s demo                                  | 60 seconds               | 1:00                |
| Product manager’s introduction and demo           | 8 seconds                | 1:08                |
| CEO’s introduction to the product manager’s Pulse | 5 seconds                | 1:13                |

At **0:25** in the CEO’s presentation, the viewer is looking at **0:12** in the developer’s
demo. A reply there can identify that exact source frame while staying in the company room.
The executive discussion and the engineering thread keep their own audiences.

### The author chooses what travels

The product manager could just as easily break in twice during the demo. Her MP4 would
carry her own beats and instructions for where to play each one between ranges of the
developer’s MP4. She can freeze the picture and pause the original audio while she speaks,
or narrate over the moving demo. The player needs to honor that choice even when someone
seeks straight into the middle of the explanation.

Or she might want a single screenshot with her own narration. She can **copy by value**,
putting those pixels and her voice into a new beat with credit to the source. That beat
plays even if the original disappears. An author can mix original, referenced and copied
material in one Pulse.

Credit, access and playback are separate. If everyone with the original URL can fetch the
whole movie, a pointer to five seconds can expose the other fifty-five. When the audience
should see only the screenshot, include the approved pixels and attribution and leave out
any link that would open the private source.

## Out to the agency and back

A marketing director at a contracted agency belongs to the company-wide room. She sees the
CEO’s post and forwards the demonstration approved for the campaign to a private room on
the agency’s Matrix server. The agency team records a few beats, shares its own working
project through its Vault and collaborates on the campaign. The company’s raw footage and
internal conversations stay put.

For YouTube, Instagram and LinkedIn, the team renders self-contained cuts with the selected
material included by value. An ordinary video player plays the media inside the file. A
Pulse player can also follow a linked sequence.

The director returns to the launch room shared with the developer and product manager.
She posts the finished spots and links. The first spot opens with “Watch these two clips.” The
engineering team recognizes the line. The agency heard it in the product manager’s intro
without ever seeing the engineering thread.

## A correction is a choice for the viewer

The developer finds a missing step. A published Pulse can be **amended or deleted**. Nobody
edits its bytes in place. To amend it, the developer publishes a new cut and records a
pointer from the old publication to the new one outside the original MP4.

The product manager and CEO can each decide whether to publish an amendment of their own.
Here both have done so. Solid arrows show what each author chose to play. Dotted arrows
show the alternatives a viewer can follow.

```mermaid
flowchart LR
    CEO1["CEO introduction"] --> PM1["Product introduction"] --> Demo1["Original demo"]
    CEO2["New CEO introduction"] --> PM2["New product introduction"] --> Demo2["Corrected demo"]
    CEO1 -.-> CEO2
    PM1 -.-> PM2
    Demo1 -.-> Demo2
```

Open the original CEO post and the player offers **Watch the newer version** or **Keep watching**.
Take the newer path and the player follows its references, skipping hints for the two older
videos you’ll never reach. Open the current CEO post directly and there are no alerts about
the old chain. Someone reviewing the original discussion can stay on the original path and
consider a correction when they reach the affected beat.

If a referenced publication has been deleted or is out of reach, the player should identify
the missing passage. Silently substituting a different cut could change what the speaker
meant. A copy already incorporated by value has its own lifetime.

## Five independent parts

Pulse Chat is the experience these projects can provide together. Each has a job of its own.
You can record a Pulse without sending it, run a Vault without chat, or hold a conversation
in SuperChat without anyone recording a video.

| Project                                                                                      | Its part in the conversation                                                                                |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [Pulse Camera](../README.md)                                                                 | Capture a beat, edit a Pulse and answer while watching.                                                     |
| [Pulse Desktop](../src/features/collab/README.md#shared-pulses-in-pulse-desktop)             | Capture the desktop and work with other devices on an editable project.                                     |
| [PulseVault](https://github.com/mieweb/pulsevault)                                           | Give an organization control over storage and retrieval of large media for both composing and distributing. |
| [SuperChat](https://github.com/mieweb/matrix-chat-server/blob/main/docs/superchat-events.md) | Present a feed, threads and reactions, preserving the context someone was responding to.                    |
| [Matrix](https://github.com/mieweb/matrix-chat-server)                                       | Carry posts, asset references, replies and room membership across participating servers.                    |

An organization can run a Vault on the internet, inside its network or behind a VPN. It
can host Matrix alongside the Vault or run them separately. Camera and Desktop can work
peer to peer without either server.

**A room can deliver a URL that its members cannot reach.** In a simple deployment, knowing
the URL and having a network route may be enough to fetch the file. A reverse proxy or the
host can require additional authorization. Sharing the URL in a private room alone gives
the media no protection if someone passes it on.

Matrix federation lets the agency and the company share a room while each operates its own
server. Each server keeps the events for the rooms it participates in. A forward creates
a new post for the receiving room, with its own replies and reactions. There is no global
conversation that follows an asset everywhere it goes.

Vaults do not federate today. A separate future option is to cache an approved copy closer
to the audience. The post could keep the original publisher’s URL while a player uses the
asset GUID to find the exact same bytes at a local Vault. That copy needs its own access
and retention decisions, especially when the origin is behind a VPN.

## A smaller audience

A parent and daughter use a health system portal to talk with their family doctor and an
oncologist. The two practices and a hospital each operate a Matrix server. A room brings
the family and care team together. The doctors have a separate conversation. One doctor
records an explanation for the family using an approved image from that discussion.

The family can reply at the image. The clinical side conversation stays with its participants.
The doctor can share the explanation without revealing where the private discussion took
place, who else was there or how to retrieve the rest of the source material.

People and AI agents can be invited for a particular purpose, receive delegated access and
leave when the work is done. Each server applies its own policy to membership, linked rooms
and history. People may want to keep one conversation and let another expire. A preference
on one server cannot erase a copy already held elsewhere. The same question applies to
every forward, from a care discussion to a product launch. **What should the next person
be able to see?**

## What works today

Pulse supports [peer editing](persistence.md#edit-a-pulse-together), [publishing an MP4](../README.md#published-mp4-format)
and [starting a reply at a frame](persistence.md#published-playback-links). On the public
Vault, a posted video reply plays separately and is available to holders of the original
link. The [MP4 proposal](https://mieweb.github.io/pulse/mp4-format.html#replies) describes credits and source
ranges. [Issue #473](https://github.com/mieweb/pulse/issues/473) starts with the player and
editor work for in-context reactions and standalone excerpts.

The integrated feed, linked playback, amendment hints, Vault-backed project collaboration
and cross-Vault caching described here are proposed. The [Matrix server is a pilot](https://github.com/mieweb/matrix-chat-server/issues/28)
for synthetic data. The care story illustrates the privacy requirements a future deployment
would have to meet.
