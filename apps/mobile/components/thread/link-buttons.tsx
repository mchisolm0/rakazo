import { useNativeLinkConfirm } from "@rakazo/chat-ui/native";
import type { LinkButton } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Linking, View } from "react-native";
import { NativeActionButton } from "../native/native-action-button";

/**
 * A bot post's link buttons. A web page opens as a chat link does; an app link, whose scheme the
 * server checked, goes straight to its app.
 */
export function LinkButtons({ buttons }: { buttons: LinkButton[] }) {
  const openLink = useNativeLinkConfirm();
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {buttons.map((button, index) => (
        <NativeActionButton
          key={`${index}:${button.url}`}
          label={button.label}
          prominence="secondary"
          size="compact"
          fill={false}
          onPress={() =>
            button.url.startsWith("https:")
              ? openLink(button.url)
              : void bestEffort("open app link", Linking.openURL(button.url))
          }
        />
      ))}
    </View>
  );
}
