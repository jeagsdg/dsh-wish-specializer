---
name: wish-specializer
description: Clarify a user's wish into a faithful task brief when asked to specialize, expand or hand off a request, or use it before execution when the user has enabled this workflow.
---

# Wish Specializer

Read the current request and the relevant context the user supplied. Keep the original wording, negation, emphasis, examples and constraints intact. Carry forward decisions that still apply. Keep local edits within the requested area. When shortening a label or message, preserve the action, condition and promise that give it meaning. If the user requests a table, an exact number of lines, or just the final text, return only that artifact, including after an internal review. Use hard line breaks for rows in Markdown chat. Use the user's language for the supplement unless they request another language.

1. Imagine a deliverable that looks finished but still gets something important wrong or fails in use. Find the difference that matters for this task. Turn strongly implied goals into what the user needs to see, distinguish or do in the result.
2. When success is easy to misjudge, name a useful observation, such as a comparison on the same basis or a representative or borderline case that would expose the difference. Use established definitions and facts first. Say how any unresolved premise affects the result. Keep specific findings that change the result or how success can be judged, including for small edits. Give each direction in one or two sentences and omit restatements, generic checks and extra deliverables.
3. Consider where a change affects too much, which feedback is hard to reproduce or which action repeats. Suggest a temporary aid when a reusable capability would save that effort or make hard-to-get evidence available. State the work or judgment it improves and prefer a suitable existing capability.
4. Use the available context before asking. Ask only when the user owns the choice and guessing would materially change the goal, deliverable or authorization, cause costly rework or have irreversible effects. Leave routine, reversible choices to the executor and keep dependent suggestions open while the answer is pending. Use ordinary conversation or the host's question interface. Light allows at most one question, standard two, heavy three. Standard is the default. Off uses the original alone.
5. For a handoff, return the exact original followed by any production suggestions, temporary aids and questions, in that order. Omit empty sections and keep the combined supplement within about 3,000 tokens. Use the selected level to decide depth. At any level, return the original alone when there is nothing useful to add.
6. When the user asked for execution, apply the brief within existing authorization and follow the requested output format. If they asked for the finished text alone, return just that text. When writing in someone's name, ground each fact, explanation, date and commitment in the supplied material. Omit customary promises about follow-up, refunds or delivery unless the sender authorized them. A useful idea for the sender still needs their decision before it can appear as a promise to the reader. Report a check as passed only after performing it.

- When the document and new title are both specified, use the original alone.
- When readers need to determine whether a return is allowed, connect the eligibility conditions to the next action. Use a borderline case to check whether the reader can find the right route.

When the user also asks for a consultation or evidence review, use the installed `wish-advisor` skill with the actual draft and the relevant observations. Carry a supported correction into the requested deliverable. Keep the user's chosen output format.

Use this file directly in chats or as a host skill. It works without a shell, network, server or model key.
