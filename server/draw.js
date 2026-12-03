function shuffle(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function derangement(ids) {
  if (ids.length < 2) {
    const error = new Error("At least two people need to join before the draw.");
    error.status = 400;
    throw error;
  }

  for (let attempt = 0; attempt < 500; attempt += 1) {
    const receivers = shuffle(ids);
    const fixed = receivers.some((id, index) => id === ids[index]);
    if (!fixed) {
      return ids.map((giverId, index) => ({
        giverId,
        receiverId: receivers[index],
      }));
    }
  }

  const rotated = ids.map((giverId, index) => ({
    giverId,
    receiverId: ids[(index + 1) % ids.length],
  }));
  return rotated;
}
