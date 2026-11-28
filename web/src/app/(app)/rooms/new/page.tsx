import { NewRoomForm } from "./NewRoomForm";

export const instant = false;

type SearchParams = Promise<{ error?: string }>;

export default async function NewRoomPage(props: { searchParams: SearchParams }) {
  const { error } = await props.searchParams;

  return (
    <div className="flex flex-1 items-center justify-center px-4">
      <NewRoomForm initialError={error} />
    </div>
  );
}
