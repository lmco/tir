import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { userCheck } from "~/server/utils/permissionCheck";

const {
  validateSession,
  userFindByPk,
  boundaryFindAll,
  membershipFindAll,
  companyMembershipFindAll,
  notificationCreate,
  linkFindOne,
} = vi.hoisted(() => ({
  validateSession: vi.fn(),
  userFindByPk: vi.fn(),
  boundaryFindAll: vi.fn(),
  membershipFindAll: vi.fn(),
  companyMembershipFindAll: vi.fn(),
  notificationCreate: vi.fn(),
  linkFindOne: vi.fn(),
}));
vi.mock("~/db/models", () => ({
  User: { findByPk: userFindByPk },
  Boundary: { findAll: boundaryFindAll },
  Boundary_User: { findAll: membershipFindAll },
  Tier_User: { findAll: companyMembershipFindAll },
  TirNotification: { create: notificationCreate },
  TirNotifications_User: { findOne: linkFindOne },
}));
vi.mock("~/server/auth/sessionService", () => ({
  SessionService: class {
    validateSession = validateSession;
  },
}));
vi.mock("~/server/utils/token", () => ({
  readBearerToken: () => undefined,
  requestContext: () => ({}),
}));
vi.mock("~/server/utils/config/tirConfig", () => ({}));

const SENDER = 7;
const FELLOW_MEMBER = 8;
const STRANGER = 9;
const SHARED_BOUNDARY = 3;

type Request = { cookies: Record<string, string>; body?: unknown };
type MembershipQuery = { where: { UserId?: number; BoundaryId?: number[] } };
const EDITOR = 3;
const membership = (UserId: number) => ({
  UserId,
  BoundaryId: SHARED_BOUNDARY,
  BoundaryRoleId: EDITOR,
});

const addUser = vi.fn();

beforeEach(() => {
  vi.stubGlobal("defineEventHandler", (handler: unknown) => handler);
  vi.stubGlobal("logger", { warning: vi.fn() });
  vi.stubGlobal("getCookie", (event: Request, name: string) => event.cookies[name]);
  vi.stubGlobal("readBody", (event: Request) => Promise.resolve(event.body));
  vi.stubGlobal("createError", (error: { statusMessage: string }) =>
    Object.assign(new Error(error.statusMessage), error),
  );
  vi.stubGlobal("userCheck", userCheck);
  membershipFindAll.mockImplementation(({ where }: MembershipQuery) => {
    if (where.UserId === SENDER) return Promise.resolve([membership(SENDER)]);
    if (where.BoundaryId?.includes(SHARED_BOUNDARY)) {
      return Promise.resolve([membership(SENDER), membership(FELLOW_MEMBER)]);
    }
    return Promise.resolve([]);
  });
  boundaryFindAll.mockResolvedValue([{ id: SHARED_BOUNDARY, TierId: 1, inheritRoles: false }]);
  companyMembershipFindAll.mockResolvedValue([]);
  notificationCreate.mockResolvedValue({ id: 1, addUser });
  linkFindOne.mockResolvedValue({ setDataValue: vi.fn(), save: vi.fn() });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const signedIn = () => {
  validateSession.mockResolvedValue({ UserId: SENDER });
  userFindByPk.mockResolvedValue({ id: SENDER, UserRoleId: 2 });
  return { tirsession: "session-id" };
};

const post = async (cookies: Record<string, string>, body: unknown) => {
  const { default: handler } = await import("~/server/api/config/alert.post");
  return handler({ cookies, body } as never);
};

const send = (cookies: Record<string, string>, recipients: number[]) =>
  post(cookies, {
    message: "Due soon",
    NotificationCategoryId: 2,
    id: 99,
    creationDate: "2000-01-01",
    BoundaryUsers: recipients.map((UserId) => ({ UserId })),
  });

test("without a session answers 401", async () => {
  await expect(send({}, [SENDER])).rejects.toMatchObject({ statusCode: 401 });
  expect(notificationCreate).not.toHaveBeenCalled();
});

test("with an expired session answers 401", async () => {
  validateSession.mockResolvedValue(null);

  await expect(send({ tirsession: "expired" }, [SENDER])).rejects.toMatchObject({
    statusCode: 401,
  });
  expect(notificationCreate).not.toHaveBeenCalled();
});

test("to a user who shares no boundary with the sender answers 403", async () => {
  await expect(send(signedIn(), [FELLOW_MEMBER, STRANGER])).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(notificationCreate).not.toHaveBeenCalled();
});

test("to the sender and a fellow boundary member creates the alert for both", async () => {
  await expect(send(signedIn(), [SENDER, FELLOW_MEMBER])).resolves.toEqual({ success: true });
  expect(notificationCreate).toHaveBeenCalledWith({
    message: "Due soon",
    NotificationCategoryId: 2,
    dueDate: undefined,
    daysLeft: undefined,
  });
  expect(addUser.mock.calls).toEqual([[SENDER], [FELLOW_MEMBER]]);
});

test("a sender with no boundary can still alert themself", async () => {
  membershipFindAll.mockResolvedValue([]);

  await expect(send(signedIn(), [SENDER])).resolves.toEqual({ success: true });
});

test("recipients that are not a list answer 400", async () => {
  const listLike = { length: 1, 0: { UserId: STRANGER } };

  await expect(
    post(signedIn(), { message: "Due soon", BoundaryUsers: listLike }),
  ).rejects.toMatchObject({ statusCode: 400 });
  expect(notificationCreate).not.toHaveBeenCalled();
});

test("an empty recipient list answers 400", async () => {
  await expect(send(signedIn(), [])).rejects.toMatchObject({ statusCode: 400 });
  expect(notificationCreate).not.toHaveBeenCalled();
});
