export function safeUser(user) {
  return {
    id: user.id ?? user._id.toString(),
    name: user.name,
    email: user.email,
    phone: user.phone ?? '',
    role: user.role,
    shgId: user.shgId?.toString() ?? null,
    accountStatus: user.accountStatus,
  }
}
