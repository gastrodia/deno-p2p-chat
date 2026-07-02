import { FunctionComponent } from "preact"

const LOGIN_PASSWORD_STORAGE = "deno-p2p-chat:login-password:v1"

const LogoutButton: FunctionComponent = () => {
  const clearSessionPassword = () => {
    sessionStorage.removeItem(LOGIN_PASSWORD_STORAGE)
  }

  return (
    <form method="POST" action="/logout" onSubmit={clearSessionPassword}>
      <button type="submit" className="btn btn-ghost btn-xs">
        Logout
      </button>
    </form>
  )
}

export default LogoutButton
