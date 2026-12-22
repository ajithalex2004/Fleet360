import { redirect } from 'next/navigation';

/** Moved: the ER Dispatch Board is now part of the Ambulance Management module. */
export default function MovedErDispatchBoard() {
  redirect('/ambulance/dispatch');
}
