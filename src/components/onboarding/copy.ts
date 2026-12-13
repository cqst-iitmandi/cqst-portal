/**
 * Copy for the public onboarding surface. Kept out of JSX so the wording can be
 * reviewed as prose (AGENTS.md: user-facing strings live in a per-module
 * `copy.ts`).
 *
 * The office console has its own `admin-copy.ts`; taxonomy labels come from
 * `src/lib/onboarding.ts` so the form and the review screen never drift.
 */

export const JOIN_COPY = {
  title: 'Join CQST',
  intro:
    'This form starts a CQST portal account. Faculty complete it directly; everyone else needs a CQST guide who approves the application before the office reviews it.',
  sections: {
    identity: {
      number: '01',
      title: 'Identity',
      description:
        'Use your IIT Mandi institute address — @iitmandi.ac.in or @students.iitmandi.ac.in. The verification code is sent there and nowhere else.',
    },
    role: {
      number: '02',
      title: 'Role and affiliation',
      description: 'The branch below is chosen by these two answers, so pick them first.',
    },
    faculty: {
      number: '03',
      title: 'Faculty details',
      description:
        'Your group, rank and projects are used to set up the group and its project records.',
    },
    academic: {
      number: '03',
      title: 'Academic details',
      description:
        'Your guide is the CQST faculty member who will approve this application.',
    },
    personal: {
      number: '04',
      title: 'Personal and emergency contact',
      description:
        'Held privately; visible only to the CQST office and chair. Never shown in the directory.',
    },
    access: {
      number: '05',
      title: 'Portal access and software',
      description:
        'A CQST Internal Web Portal account is requested with this application. Tell us which software you use on the server so the right modules are available.',
    },
    files: {
      number: '06',
      title: 'Files and declarations',
      description:
        'The photograph is used for your profile and ID card. The office reviews the ID document.',
    },
    review: {
      number: '07',
      title: 'Review and submit',
      description:
        'Check every line. After submitting, the code sent to your institute address confirms the application.',
    },
  },
  declarations: {
    safety:
      'I have read the CQST lab safety rules and will complete the safety induction before using any laboratory or equipment.',
    dataPolicy:
      'I consent to CQST storing these details in the portal for account administration, and I will tell the office if any of them change.',
  },
  files: {
    photo:
      'Passport-style photograph, JPEG or PNG, at most 2 MB. Used for your profile and ID card.',
    idCard:
      'Institute ID card or offer letter, PDF, JPEG or PNG, at most 10 MB. Not needed for faculty.',
  },
  notices: {
    closedTitle: 'Applications are closed',
    closedBody:
      'The CQST onboarding form is not accepting applications right now. Contact the CQST office if you believe this is a mistake.',
    duplicate: 'An application with this institute email is already in progress.',
  },
} as const

export const VERIFY_COPY = {
  title: 'Verify your institute email',
  intro:
    'Enter the six-digit code sent to your IIT Mandi address. The same code opens the next step of the application.',
  resend: 'Send a new code',
  resendSent: 'A new code is on its way. It is valid for 15 minutes.',
  verifiedGuide:
    'Your email is verified. Your guide has been asked to approve the application; you will hear from the office after that.',
  verifiedOffice:
    'Your email is verified. The CQST office will review the application next.',
  verifiedFaculty:
    'Your email is verified and your professor account has been created. Check your institute email for the single-use link to set your password.',
} as const

export const GUIDE_COPY = {
  title: 'Guide decision',
  approve: 'Approve application',
  reject: 'Reject application',
  noteLabel: 'Note to the office',
  noteHint:
    'Required when rejecting, optional when approving. The applicant sees the note if the application is rejected.',
  approved: 'Approved. The office has been told to review the application.',
  rejected: 'Rejected. The applicant has been told.',
  closed:
    'This link is no longer active. The application has already been decided or withdrawn.',
} as const

export const GUIDE_QUEUE_COPY = {
  title: 'Onboarding applications awaiting you',
  description:
    'Applicants who named you as their guide. The same decision is available from the link in your email until it expires.',
  empty: 'No application is waiting for your guide decision.',
  approve: 'Approve for the office',
  reject: 'Reject',
  noteLabel: 'Note to the office',
  noteHint:
    'Required when rejecting, optional when approving. The applicant sees the note if the application is rejected.',
  rejectRequired: 'Add a note of at least 5 characters before rejecting.',
  approved: 'Approved. The application is now with the CQST office.',
  rejected: 'Rejected. The applicant has been told.',
  reference: 'Application',
  position: 'Position',
  dates: 'Dates',
  openEnded: 'Open-ended',
} as const
