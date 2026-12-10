import { after } from "next/server";
import { sendPushToUser } from "./apns.server";

export function commentPushMessage(input: {
  senderName: string;
  type: "comment" | "reply";
  postId: number;
  postTitle: string;
}) {
  return {
    title: input.type === "reply" ? "새 답글" : "새 댓글",
    body: input.type === "reply"
      ? `${input.senderName}님이 내 댓글에 답글을 남겼습니다.`
      : `${input.senderName}님이 "${input.postTitle}"에 댓글을 남겼습니다.`,
    data: { post_id: input.postId },
  };
}

/** 응답을 보낸 뒤 댓글 알림 푸시를 보낸다. 실패해도 댓글 저장에는 영향이 없다. */
export function queueCommentPush(
  db: Parameters<typeof sendPushToUser>[0],
  recipientId: string,
  input: Parameters<typeof commentPushMessage>[0],
) {
  // 댓글은 이미 저장됐다. 여기서 던지면 클라이언트 재시도로 댓글이 중복될 수 있다.
  try {
    after(() => sendPushToUser(db, recipientId, commentPushMessage(input)).catch(() => {
      console.warn("[push] 댓글 푸시 처리 실패");
    }));
  } catch (error) {
    console.warn("[push] 댓글 푸시 예약 실패", { message: (error as Error).message });
  }
}
