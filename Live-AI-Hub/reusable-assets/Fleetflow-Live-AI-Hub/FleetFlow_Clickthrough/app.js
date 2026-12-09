const steps = [
  { image: 'operator2/01-operator2-sign-in.jpg', title: 'Sign in as Operator 2', kind: 'Start here', instruction: 'Sign in as <strong>operator1@mail.com</strong> or <strong>operator2@mail.com</strong>.', detail: '', action: { label: 'Sign in', position: [50, 67] }, alt: 'FleetFlow sign-in screen with the Operator 2 account.' },
  { image: 'operator2/02-control-tower-trip-119.jpg', title: 'Open the assigned trip', kind: 'Click', instruction: 'In <strong>Control Tower</strong>, click on any of the trips displayed under <strong>Dispatch Queue</strong>.', detail: 'Only trips assigned to the signed-in operator appear in the operational queue.', action: { label: 'Open Trip #119', position: [70, 77] }, alt: 'FleetFlow Control Tower for Morgan Operator 2 with Trip 119 selected.' },
  { image: 'operator2/03-planner-route-options.jpg', title: 'Generate route options', kind: 'Review', instruction: 'Let <strong>FleetFlow Planner</strong> gather route, customer, and driver evidence for Trip #119.', detail: 'The planner evaluates a primary route and two alternatives before the operator decides.', action: { label: 'Review route options', position: [50, 49] }, alt: 'FleetFlow Planner loading route options for Trip 119.' },
  { image: 'operator2/04-planner-evidence.jpg', title: 'Compare the recommendation', kind: 'Review', instruction: 'Review the recommendation, evidence, trade-offs, route conditions, and cost comparison.', detail: 'Alternative 2 is recommended because it avoids barriers and has the strongest overall operational fit.', action: { label: 'Compare routes', position: [50, 25] }, alt: 'FleetFlow Planner showing the detailed route recommendation for Trip 119.' },
  { image: 'operator2/05-route-submission.jpg', title: 'Submit Alternative 2', kind: 'Click', instruction: 'Select the <strong>recommended trip</strong>, enter the operator comment, and submit the route.', detail: 'The recorded decision includes the driver-availability note and remains auditable.', action: { label: 'Submit Alternative 2', position: [50, 92] }, alt: 'FleetFlow Planner route submission section with Alternative 2 selected.' },
  { image: 'operator2/06-route-approved.jpg', title: 'Verify route approval', kind: 'Complete', instruction: 'Return to <strong>Control Tower</strong> and verify that Alternative 2 was approved for Trip #119.', detail: 'The approval notification confirms that the route decision is being saved for dispatch and Fleet Knowledge.', action: { label: 'Open Shipment Order', position: [4, 37], align: 'start' }, alt: 'FleetFlow Control Tower showing the approved Alternative 2 notification for Trip 119.' },
  { image: 'operator2/07-ai-agent-review.jpg', title: 'Inspect the saved review', kind: 'Review', instruction: 'Open <strong>View details</strong> to inspect the approved recommendation, sources, route comparison, and approver comment.', detail: 'The AI Agent Review preserves the exact rationale that supports the dispatch decision.', action: { label: 'Close review', position: [62, 91] }, alt: 'FleetFlow Shipment Order AI Agent Review for Trip 119.' },
  { image: 'operator2/08-shipment-confirm.jpg', title: 'Confirm the shipment', kind: 'Click', instruction: 'For <strong>Trip #119</strong>, select <strong>Confirm shipment</strong>.', detail: 'Confirmation moves the approved route from dispatcher review into the confirmed-order record.', action: { label: 'Confirm shipment', position: [91, 45] }, alt: 'FleetFlow Shipment Order page with Confirm shipment action for Trip 119.' },
  { image: 'operator2/09-shipment-confirmed.jpg', title: 'Verify shipment confirmation', kind: 'Complete', instruction: 'Confirm the success banner and the updated dispatcher count.', detail: 'Trip #119 is now retained as a confirmed shipment for Operator 2.', action: { label: 'Open Fleet Knowledge', position: [5, 26], align: 'start' }, alt: 'FleetFlow Shipment Order page showing that Shipment Order 119 is confirmed.' },
  { image: 'operator2/10-knowledge-question.jpg', title: 'Ask about Trip #119', kind: 'Click', instruction: 'In <strong>Fleet Knowledge Chat</strong>, ask <strong>“get details of trip 119”</strong>.', detail: 'Fleet Knowledge Chat allows operators to better understand the rationale behind the AI Agent recommendation, using a conversational interface that is grounded on the AI Agent output evidence. It searches only approved evidence that is available to Morgan Operator 2.', action: { label: 'Ask about Trip #119', position: [50, 70] }, alt: 'Fleet Knowledge Chat with a question for Trip 119.' },
  { image: 'operator2/11-knowledge-trip-answer.jpg', title: 'Review operator-scoped evidence', kind: 'Review', instruction: 'Review the grounded answer for Trip #119, including the approved route, driver note, and evidence source.', detail: 'The answer is restricted to the operator’s assigned records and cites the matching trip.', action: { label: 'Ask about route risk', position: [50, 72] }, alt: 'Fleet Knowledge Chat answer for Trip 119 with scoped evidence.' },
  { image: 'operator2/12-knowledge-risk-answer.jpg', title: 'Review high-risk trips', kind: 'Complete', instruction: 'Ask <strong>“Which approved trips have high route risk?”</strong> and inspect the cited result.', detail: 'The response returns only the approved, operator-available trips and their evidence.', action: { label: 'Finish walkthrough', position: [50, 82] }, alt: 'Fleet Knowledge Chat showing high-risk approved trips with evidence sources.' },
];

const diagrams = [
  { image: 'personas.png', title: 'Personas and operating roles', label: 'FleetFlow design · personas', alt: 'FleetFlow personas and operating roles diagram.' },
  { image: 'statediagram.png', title: 'Route decision state model', label: 'FleetFlow design · state model', alt: 'FleetFlow route decision state diagram.' },
  { image: 'architecture.png', title: 'FleetFlow AI architecture', label: 'FleetFlow design · architecture', alt: 'FleetFlow AI architecture diagram.' },
];

const welcomeScreen = document.querySelector('#welcome-screen');
const walkthroughScreen = document.querySelector('#walkthrough-screen');
const endScreen = document.querySelector('#end-screen');
const diagramFlowScreen = document.querySelector('#diagram-flow-screen');
const beginButton = document.querySelector('#begin-button');
const designFlowButton = document.querySelector('#design-flow-button');
const returnHomeButton = document.querySelector('#return-home-button');
const homeLink = document.querySelector('#home-link');
const image = document.querySelector('#step-image');
const frame = document.querySelector('#screenshot-frame');
const stepAction = document.querySelector('#step-action');
const stepActionLabel = document.querySelector('#step-action-label');
const stepTitle = document.querySelector('#step-title');
const stepEyebrow = document.querySelector('#step-eyebrow');
const stepCount = document.querySelector('#step-count');
const guideKind = document.querySelector('#guide-kind');
const guideInstruction = document.querySelector('#guide-instruction');
const guideDetail = document.querySelector('#guide-detail');
const previousButton = document.querySelector('#previous-button');
const nextButton = document.querySelector('#next-button');
const progressValue = document.querySelector('#progress-value');
const diagramImage = document.querySelector('#diagram-image');
const diagramTitle = document.querySelector('#diagram-title');
const diagramEyebrow = document.querySelector('#diagram-eyebrow');
const diagramCount = document.querySelector('#diagram-count');
const diagramPreviousButton = document.querySelector('#diagram-previous-button');
const diagramNextButton = document.querySelector('#diagram-next-button');
const diagramHomeButton = document.querySelector('#diagram-home-button');
const welcomeCount = document.querySelector('#welcome-count');
const endCount = document.querySelector('#end-count');

function routeFromHash() {
  if (window.location.hash === '#end') return { screen: 'end' };
  const diagramMatch = window.location.hash.match(/^#design-(\d+)$/);
  if (diagramMatch) {
    const index = Number(diagramMatch[1]) - 1;
    if (index >= 0 && index < diagrams.length) return { screen: 'design', index };
  }
  const match = window.location.hash.match(/^#step-(\d+)$/);
  if (match) {
    const index = Number(match[1]) - 1;
    if (index >= 0 && index < steps.length) return { screen: 'walkthrough', index };
  }
  return { screen: 'welcome' };
}

function renderDiagram(index) {
  const diagram = diagrams[index];
  diagramImage.classList.remove('is-changing');
  void diagramImage.offsetWidth;
  diagramImage.classList.add('is-changing');
  diagramImage.src = `images/${diagram.image}`;
  diagramImage.alt = diagram.alt;
  diagramTitle.textContent = diagram.title;
  diagramEyebrow.textContent = diagram.label;
  diagramCount.textContent = `${String(index + 1).padStart(2, '0')} / ${String(diagrams.length).padStart(2, '0')}`;
  diagramPreviousButton.disabled = index === 0;
  diagramNextButton.hidden = index === diagrams.length - 1;
  diagramNextButton.disabled = index === diagrams.length - 1;
}

function setRoute(hash) {
  const location = `${window.location.pathname}${hash}`;
  window.history.pushState({}, '', location);
  render();
}

function renderStep(index) {
  const step = steps[index];
  frame.classList.remove('is-changing');
  void frame.offsetWidth;
  frame.classList.add('is-changing');
  image.src = `images/${step.image}`;
  image.alt = step.alt;
  stepTitle.textContent = step.title;
  stepEyebrow.textContent = `FleetFlow workflow · ${String(index + 1).padStart(2, '0')}`;
  stepCount.textContent = `${String(index + 2).padStart(2, '0')} / ${String(steps.length + 2).padStart(2, '0')}`;
  guideKind.textContent = step.kind;
  guideInstruction.innerHTML = step.instruction;
  guideDetail.textContent = step.detail;
  guideDetail.hidden = !step.detail;
  stepAction.style.left = `${step.action.position[0]}%`;
  stepAction.style.top = `${step.action.position[1]}%`;
  stepAction.classList.toggle('click-action--start', step.action.align === 'start');
  stepAction.classList.toggle('click-action--end', step.action.align === 'end');
  stepActionLabel.textContent = step.action.label;
  stepAction.setAttribute('aria-label', `${step.action.label}. Continue to the next step.`);
  previousButton.disabled = index === 0;
  nextButton.innerHTML = index === steps.length - 1 ? 'Finish <span aria-hidden="true">→</span>' : 'Next <span aria-hidden="true">→</span>';
  progressValue.style.width = `${((index + 1) / steps.length) * 100}%`;
}

function render() {
  const route = routeFromHash();
  welcomeScreen.hidden = route.screen !== 'welcome';
  walkthroughScreen.hidden = route.screen !== 'walkthrough';
  endScreen.hidden = route.screen !== 'end';
  diagramFlowScreen.hidden = route.screen !== 'design';
  if (route.screen === 'walkthrough') renderStep(route.index);
  if (route.screen === 'design') renderDiagram(route.index);
}

function advance() {
  const route = routeFromHash();
  if (route.screen !== 'walkthrough') return;
  if (route.index === steps.length - 1) return setRoute('#end');
  setRoute(`#step-${route.index + 2}`);
}

function retreat() {
  const route = routeFromHash();
  if (route.screen !== 'walkthrough') return;
  if (route.index === 0) return setRoute('');
  setRoute(`#step-${route.index}`);
}

function advanceDiagram() {
  const route = routeFromHash();
  if (route.screen === 'design' && route.index < diagrams.length - 1) setRoute(`#design-${route.index + 2}`);
}

function retreatDiagram() {
  const route = routeFromHash();
  if (route.screen === 'design' && route.index > 0) setRoute(`#design-${route.index}`);
}

function returnHome() {
  setRoute('');
  homeLink.focus();
}

beginButton.addEventListener('click', () => setRoute('#step-1'));
designFlowButton.addEventListener('click', () => setRoute('#design-1'));
returnHomeButton.addEventListener('click', returnHome);
homeLink.addEventListener('click', returnHome);
stepAction.addEventListener('click', advance);
nextButton.addEventListener('click', advance);
previousButton.addEventListener('click', retreat);
diagramPreviousButton.addEventListener('click', retreatDiagram);
diagramNextButton.addEventListener('click', advanceDiagram);
diagramHomeButton.addEventListener('click', returnHome);
window.addEventListener('popstate', render);
window.addEventListener('hashchange', render);
window.addEventListener('keydown', (event) => {
  const route = routeFromHash();
  if (event.key === 'ArrowRight' && route.screen === 'walkthrough') advance();
  if (event.key === 'ArrowLeft' && route.screen === 'walkthrough') retreat();
  if (event.key === 'ArrowRight' && route.screen === 'design') advanceDiagram();
  if (event.key === 'ArrowLeft' && route.screen === 'design') retreatDiagram();
  if (event.key === 'Escape' && route.screen !== 'welcome') returnHome();
});

const formattedWorkflowTotal = String(steps.length + 2).padStart(2, '0');
welcomeCount.textContent = `01 / ${formattedWorkflowTotal}`;
endCount.textContent = `${formattedWorkflowTotal} / ${formattedWorkflowTotal}`;

render();
