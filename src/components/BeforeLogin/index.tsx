'use client'

import { useTranslation } from '@payloadcms/ui'

const BeforeLogin = () => {
  const { i18n } = useTranslation()
  const isEnglish = i18n.language === 'en'

  return (
    <p>
      <b>{isEnglish ? 'Welcome to the admin panel.' : 'به پنل مدیریت خوش آمدید.'}</b>
      {isEnglish ? ' Sign in to manage your site content.' : ' برای مدیریت محتوای سایت خود وارد شوید.'}
    </p>
  )
}

export default BeforeLogin
