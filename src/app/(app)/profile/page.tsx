import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { ProfileForm } from '@/components/profile/profile-form'
import { createClient } from '@/lib/supabase/server'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Profile' }

export default async function ProfilePage() {
  const session = await requirePageAccess('/profile')
  const supabase = await createClient()

  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name, display_name, department, role_title, email')
    .eq('id', session.id)
    .maybeSingle()

  if (!profile) redirect('/login')

  return (
    <div className="space-y-7">
      <header className="border-b border-line pb-6">
        <p className="text-stamp text-gold-700">Account</p>
        <h1 className="mt-2 font-display text-3xl leading-tight text-ink">Your profile</h1>
        <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-ink-500">
          Your name appears on every record you sign. Keep it accurate.
        </p>
      </header>

      <ProfileForm
        email={profile.email}
        fullName={profile.full_name}
        displayName={profile.display_name}
        department={profile.department}
        roleTitle={profile.role_title}
        roleLabel={session.roleLabel}
      />
    </div>
  )
}
