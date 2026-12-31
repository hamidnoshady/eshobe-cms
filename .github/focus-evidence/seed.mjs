import { getPayload } from 'payload'
import config from '../../../candidate-app/src/payload.config.ts'

const payload = await getPayload({ config })
const user = await payload.create({
  collection: 'users',
  data: {
    email: process.env.FOCUS_USER_EMAIL,
    password: process.env.FOCUS_USER_PASSWORD,
    role: 'platformAdmin',
  },
})
if (user.role !== 'platformAdmin') throw new Error('Synthetic operator has the wrong role')
// This account and all database state are discarded with the job's service.
process.exit(0)
