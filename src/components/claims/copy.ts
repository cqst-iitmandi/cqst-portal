/** User-facing strings for the claim flow. Kept out of JSX so copy stays in one place. */

export const CLAIM_COPY = {
  decisionHeading: 'Your decision',
  decisionHintFinal:
    'This approval closes the claim and records you as the deciding authority.',
  decisionHintStage1: 'Approve to pass the claim on, or return it to the claimant.',
  decisionHintGuide: 'Recommend to the Chairperson, or return it to the claimant.',
  comments: 'Comments',
  commentsHint: 'Required for a return or a rejection; optional when approving.',
  approve: 'Approve',
  approveGuide: 'Recommend to the chair',
  approveFinal: 'Approve — final',
  decideReturn: 'Return for correction',
  decideReject: 'Reject',
  trailHeading: 'Approval trail',
  trailEmpty: 'No decision has been recorded at any stage yet.',
  resubmit: 'Resubmit claim',
  resubmitHeading: 'Returned for correction',
  awaitingHeading: 'Awaiting a decision',
  routingHeading: 'Route',
  claimsSection: 'Claims',
  claimsSectionEmpty: 'No claim is waiting on you at the office or chair stage.',
} as const
