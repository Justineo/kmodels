<script setup lang="ts" vapor>
import { computed } from "vue";
import type { WebsiteModel } from "../catalog/website-schema.ts";
import UiTooltip from "./UiTooltip.vue";

const props = defineProps<{
  price: WebsiteModel["pricing"]["input"];
  group?: { expanded: boolean; toggleLabel: string };
}>();
const emit = defineEmits<{ selectPricing: [] }>();

const rate = computed(() => (props.price && "amount" in props.price ? props.price : undefined));
const unit = computed(() => {
  const value = rate.value?.displayUnit;
  return value === undefined || value === "1M tokens" ? undefined : `/ ${value}`;
});
const explanation = computed(() => {
  const price = props.price;
  if (!price) return;
  if ("varies" in price) return price.description;
  if (price.basis) return `${price.basis}.`;
});
const label = computed(() => {
  const text = rate.value?.accessibleText ?? "Varies";
  const action = props.group?.toggleLabel ?? "Open pricing details";
  return `${text}. ${explanation.value} ${action}`;
});
</script>

<template>
  <td class="price-cell numeric" :aria-label="explanation ? undefined : rate?.accessibleText">
    <UiTooltip
      v-if="explanation"
      as="button"
      type="button"
      :class="rate ? 'price-reference-trigger' : 'tooltip-text-trigger table-status-trigger'"
      :content="explanation"
      :aria-label="label"
      :aria-expanded="group?.expanded"
      @click="emit('selectPricing')"
    >
      <template v-if="rate">
        <span class="price-value price-reference-value">{{ rate.amount }}</span>
        <small v-if="unit">{{ unit }}</small>
      </template>
      <template v-else>Varies</template>
    </UiTooltip>
    <template v-else-if="rate">
      <span class="price-value">{{ rate.amount }}</span>
      <small v-if="unit">{{ unit }}</small>
    </template>
    <span v-else class="price-value">—</span>
  </td>
</template>
