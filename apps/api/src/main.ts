import { createApp } from './app'
import { readAuthConfig } from './auth/auth-config'

async function main() {
  const app = await createApp(false, readAuthConfig())
  app.enableShutdownHooks()
  await app.listen(Number(process.env.PORT ?? '3000'), process.env.HOST ?? '127.0.0.1')
}

void main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
