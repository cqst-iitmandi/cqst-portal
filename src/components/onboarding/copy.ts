/**
 * Copy for the public onboarding surface. Kept out of JSX so the wording can be
 * reviewed as prose (AGENTS.md: user-facing strings live in a per-module
 * `copy.ts`).
 *
 * The office console has its own `admin-copy.ts`; taxonomy labels come from
 * `src/lib/onboarding.ts` so the form and the review screen never drift.
 */

export const JOIN_COPY = {
  title: 'Join the portal',
  intro:
    'This form starts a portal account. Faculty complete it directly; everyone else needs a guide who approves the application before the office reviews it.',
  sections: {
    identity: {
      number: '01',
      title: 'Identity',
      description:
        'Use your IIT Mandi institute address — @iitmandi.ac.in, @students.iitmandi.ac.in or @projects.iitmandi.ac.in (project staff). Portal mail goes to that address, and the domain is how the application is verified.',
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
        'Your guide is the faculty member who will approve this application.',
    },
    personal: {
      number: '04',
      title: 'Personal and emergency contact',
      description:
        'Held privately; visible only to the office and chair. Never shown in the directory.',
    },
    access: {
      number: '05',
      title: 'Portal access and software',
      description:
        'An internal web portal account is requested with this application. Tell us which software you use on the server so the right modules are available.',
    },
    files: {
      number: '06',
      title: 'Photograph and declarations',
      description:
        'The photograph is required for your profile and ID card. The institute ID or offer letter is optional; the office reviews it if it is attached.',
    },
    review: {
      number: '07',
      title: 'Review and submit',
      description:
        'Check every line. Submitting sends the application straight to your guide, or to the office for a faculty application.',
    },
  },
  declarations: {
    termsTitle: 'Terms and conditions',
    terms: [
      'Laboratory safety: complete the centre safety induction before using any lab, laser, cryogenic, chemical or electrical equipment. Wear the required PPE, never work alone on hazardous equipment, and report every incident or near miss to the office immediately.',
      'Account and data: your portal account is personal. Do not share your password, session, OTP or files. Institute and research data must stay on centre systems unless the office approves a transfer; do not store unrelated personal or illegal material.',
      'HPC fair use: the workstation is shared. Keep to 96 CPU threads, 22 GB RAM and one GPU job; run long work through Pueue, not an interactive Jupyter session. Per-job scratch data is deleted seven days after a job finishes, and NAS quotas apply.',
      'Software and network: install Python/R packages in your own environment. System-wide or licensed software needs an IT / Server / HPC Support ticket. Do not run crypto mining, public services, scans or unauthorised network tools.',
      'Consequences: the office may suspend an account, delete unauthorised data or withdraw HPC access for misuse, and may report serious safety or data incidents under IIT Mandi policy.',
    ],
    safety:
      'I have read the lab safety rules and will complete the safety induction before using any laboratory or equipment.',
    dataPolicy:
      'I consent to these details being stored in the portal for account administration, and I will tell the office if any of them change.',
  },
  files: {
    photo:
      'Required. Passport-style photograph, JPEG or PNG, at most 2 MB. Used for your profile and ID card.',
    idCard:
      'Optional. Institute ID card or offer letter, PDF, JPEG or PNG, at most 10 MB. Not needed for faculty.',
  },
  notices: {
    closedTitle: 'Applications are closed',
    closedBody:
      'The onboarding form is not accepting applications right now. Contact the office if you believe this is a mistake.',
    duplicate: 'An application with this institute email is already in progress.',
  },
  submitted: {
    title: 'Application submitted',
    guide:
      'The guide named in your application has been asked to approve it. The office reviews it after that, and the account details go to your institute address.',
    office:
      'The office reviews your application next; the account details go to your institute address.',
    faculty:
      'Your faculty account was created and the sign-in details were sent to your institute address.',
    followUp:
      'A receipt was sent to your personal address. Keep the reference above for any correspondence with the office.',
    signIn: 'Sign in to the portal',
  },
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
  approved: 'Approved. The application is now with the office.',
  rejected: 'Rejected. The applicant has been told.',
  reference: 'Application',
  position: 'Position',
  dates: 'Dates',
  openEnded: 'Open-ended',
} as const
