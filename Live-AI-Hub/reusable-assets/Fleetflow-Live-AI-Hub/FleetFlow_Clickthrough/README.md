# FleetFlow AI Click-through

A standalone guided walkthrough patterned after the InsuranceCT click-through: warm cream, brown, and teal visual treatment; one clear **begin** action; full-screen annotated frames; and a dedicated end screen with **return home**. Every recorded workflow screen has a pulsing green **Click** button over the action that advances to the next screen.

The home page also includes **view design**, a full-screen three-slide design flow for FleetFlow personas, route-decision state model, and architecture. It uses `personas.png`, `statediagram.png`, and `architecture.png`, with Previous, Next, and Return home controls.

The Operator 2 workflow is reconstructed from native-resolution 3834 × 2060 stills sampled from `FleetFlow_Backup/DemoVideo/A_Operator2.mov` and stored in `images/operator2/`:

1. Sign in as Morgan Operator 2 and open assigned Trip #119 in Control Tower.
2. Review the Planner evidence, submit the recommended Alternative 2, and verify the approval.
3. Inspect the saved AI Agent Review, then confirm the shipment in Shipment Order.
4. Use Fleet Knowledge to retrieve the operator-scoped Trip #119 details and high-risk trip answer.
5. Reach the end screen, then return home.

## Run locally

From the workspace root:

```bash
python3 -m http.server 8080 --directory /Users/madhusudhanrao/Workarea/Oradbaimlcoe
```

Open `http://localhost:8080/FleetFlow_Clickthrough/`.

The walkthrough has no external dependencies. Click the pulsing green action button, use the next and previous controls, or use the Left and Right arrow keys. Browser Back and Forward preserve the workflow screen through URL hashes.
