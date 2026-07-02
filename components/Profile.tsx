import { FunctionalComponent } from "preact"
import { User } from "@/db/user.ts"
import LogoutButton from "@/islands/LogoutButton.tsx"

const Profile: FunctionalComponent<User> = (props) => {
  return (
    <div className="flex p-4 gap-4 border-t items-center">
      <a className="flex gap-4 min-w-0 flex-1" href="/app">
        <div className="shadow-md shrink-0">
          <img
            className="size-10 rounded-box"
            src={props.avatar}
          />
        </div>
        <div className="min-w-0">
          <div className="uppercase font-semibold truncate">
            {props.username}
          </div>
          <div className="opacity-60 text-xs truncate">
            {props.email}
          </div>
        </div>
      </a>
      <div className="shrink-0">
        <LogoutButton />
      </div>
    </div>
  )
}

export default Profile
