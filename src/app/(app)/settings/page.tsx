import { redirect } from 'next/navigation'

/**
 * Settings are folded into the profile for now: the only user-editable
 * preferences that exist are name and title. Keeping the route means the user
 * menu never dead-ends.
 */
export default function SettingsPage() {
  redirect('/profile')
}
