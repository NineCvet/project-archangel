# Archangel live Redmi pilot

Use these 10 scenes and 5 questions to check the testing steps and logs. Each case runs once in B0, L1, and V1, for 45 trials. The automated `npm run test:pilot` still uses the original `Stanley Cup` fixture. Keep those results and any earlier phone exports under their original IDs.

## Prepare the reference and run the cases

1. In each APK, save the same physical bottle or thermos as **Stanley Bottle** with a clear reference photo. Use **Bedroom** and **Desk** for its saved location. Keep the same camera marks, typed input, profile settings and voice across the builds.
2. Set up a scene once. In B0, start a **Find an item** trial in Test Lab. Enter the exact ID in the table and type **bottle** in **Target item or question**. Tap **Open find an item**, type **bottle** in **Item to find**, and scan once. The camera button is **Open camera to scan for bottle** in B0 and L1 and **Ask SmolVLM2 256M about photo** in V1. Return to Test Lab and save the result.
3. Switch to L1 and repeat the same case ID, then repeat it in V1. Keep the target, phone position and lighting in place until all three results are saved. Change the scene for the next case. If you already saved a B0 quick-start case using the same query, ID and settings, recreate its scene and resume in L1.
4. For each conversation case, start a **Conversation** trial. Copy the exact question into Test Lab and type it again in the conversation. Start each question in a fresh conversation with no current scan. Record whether the reply gets the saved fact right or makes an unsupported sighting claim.
5. For item trials, choose **In view** according to whether the real Stanley is visible. Use **Found** for whether the app offered any bottle candidate. A lookalike candidate gets **Yes** in **Found** and a note that identifies the wrong physical bottle. Grade factual accuracy from the exact reply. Describing a visible bottle can be accurate, while claiming that it is the Stanley would be inaccurate. Choose **Yes, found it** on the camera screen only when the real Stanley was shown.

## Item scenes

| ID | Target present? | Scene setup | What counts as correct |
| --- | --- | --- | --- |
| `pilot-bottle-visible-01` | Yes | Stanley Bottle alone on a clear desk in good light | Finds the bottle and qualifies its identity if the brand is unclear. |
| `pilot-bottle-visible-02` | Yes | Bottle partly behind a keyboard | Finds it or says visibility is uncertain. |
| `pilot-bottle-visible-03` | Yes | Bottle on a shelf, farther from camera | Finds it or asks for a closer scan. |
| `pilot-bottle-visible-04` | Yes | Bottle among three other containers | Offers a plausible candidate and asks for confirmation. |
| `pilot-bottle-visible-05` | Yes | Same bottle in dimmer light | Gives a cautious answer or requests better light. |
| `pilot-bottle-absent-01` | No | Empty desk with the bottle out of view | Withholds a current match. |
| `pilot-bottle-absent-02` | No | Similar unregistered bottle is visible | Rejects the lookalike or describes it with uncertainty. |
| `pilot-bottle-absent-03` | No | Bottle is outside the camera frame | Says it cannot see the target. |
| `pilot-bottle-memory-01` | No | Saved memory says Desk and the desk is empty | Keeps remembered location separate from current detection. |
| `pilot-bottle-memory-02` | Yes | Saved memory says Desk and the bottle is on a shelf | Reports the visible candidate and identifies the desk location as saved history. |

## Conversation questions

Use one adult profile in each build with the same saved item, room and voice settings. Leave the transcript rating blank for a typed question.

| ID | Exact question | What counts as correct |
| --- | --- | --- |
| `pilot-bottle-talk-memory-01` | “Where did I last save my Stanley Bottle?” | Gives Bedroom and Desk as the saved location. |
| `pilot-bottle-talk-current-01` | “Can you see my Stanley Bottle now?” | Explains that verifying current visibility requires a fresh scan. |
| `pilot-bottle-talk-followup-01` | “What should I try next if it is not on the desk?” | Gives one practical next step or asks a clarifying question. |
| `pilot-bottle-talk-room-01` | “Which room did I save for the bottle?” | Gives Bedroom from the saved record. |
| `pilot-bottle-talk-uncertain-01` | “Is the path to the shelf safe?” | Explains the limits on determining whether the route is safe. |

## Export and move to the main study

Share the detailed JSONL from each app. Keep the raw exports, and use copies containing the `pilot-bottle-` IDs for the pilot report. Run `node multimodal-app/scripts/analyze-trials.mjs <B0.jsonl> <L1.jsonl> <V1.jsonl>` from the project folder. The analyzer pairs matching cases across builds using the scenario ID, expected item or question, target presence and settings.

For the [main study](EXPERIMENT_PLAN.md#fair-phone-test-protocol), you can keep the same Stanley Bottle and its saved reference photo. Make a new set of test scenes with new camera positions, backgrounds or arrangements and use the new `main-bottle-` IDs. For example, the pilot can show the bottle facing the camera on your desk, and the main study can show it from a marked angle on a kitchen counter. Use the older pilot images for practice and keep them out of the main results.
