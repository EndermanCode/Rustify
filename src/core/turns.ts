// Work that has to happen one piece after the other, in the order it was asked for.

/** Gives a function that runs what it is handed once everything handed to it before is done, whether or not that went well. */
export function createQueue(): <T>(work: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve()
  return (work) => {
    const mine = last.then(work)
    last = mine.catch(() => {})
    return mine
  }
}
