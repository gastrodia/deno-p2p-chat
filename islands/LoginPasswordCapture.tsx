import { FunctionComponent } from "preact"
import { useEffect } from "preact/hooks"

const LOGIN_PASSWORD_STORAGE = "deno-p2p-chat:login-password:v1"

interface LoginPasswordCaptureProps {
  formId: string
}

const LoginPasswordCapture: FunctionComponent<LoginPasswordCaptureProps> = (
  { formId },
) => {
  useEffect(() => {
    const form = document.getElementById(formId)
    if (!(form instanceof HTMLFormElement)) return

    const capture = () => {
      const input = form.querySelector('input[name="password"]')
      if (input instanceof HTMLInputElement) {
        sessionStorage.setItem(LOGIN_PASSWORD_STORAGE, input.value)
      }
    }

    form.addEventListener("submit", capture)
    return () => form.removeEventListener("submit", capture)
  }, [formId])

  return null
}

export default LoginPasswordCapture
